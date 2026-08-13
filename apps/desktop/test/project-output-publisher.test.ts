import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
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
import { projectOutputHelperSource } from "../src/utility/project-output-helper-source.js";

interface TestPublicationPhase {
  readonly directory_path?: string;
  readonly index?: number;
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
    lifecycleTimeoutMs?: number,
  ) {
    const dependencies = {
      artifacts: store,
      ...(lifecycle === undefined ? {} : { lifecycle }),
      ...(lifecycleTimeoutMs === undefined ? {} : { lifecycleTimeoutMs }),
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

  it("uses cwd-relative mutations without runtime directory changes", () => {
    expect(projectOutputHelperSource).not.toContain("process.chdir");
    expect(projectOutputHelperSource).not.toContain("path.resolve");
    expect(projectOutputHelperSource).not.toContain("path.join");
    expect(projectOutputHelperSource).not.toContain("execSync");
  });

  it("scrubs hostile Node preload configuration from helper processes", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const marker = join(dataRoot, "hostile-preload-marker");
    const preload = join(dataRoot, "hostile-preload.cjs");
    await writeFile(preload, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed')`);
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `--require=${preload}`;
    try {
      await publisher().complete(TASK_ID);
      await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (previous === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = previous;
    }
  });

  it("uses one final commit response without accepted/release protocol frames", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const types: unknown[] = [];

    await new ProjectOutputPublisher({
      artifacts: artifacts(),
      projects,
      testHooks: { onHelperFrame: (frame) => types.push(frame.type) },
      warning: (warning) => warnings.push(warning),
      workspaces,
    }).complete(TASK_ID);

    expect(types).not.toContain("accepted");
    expect(types).toEqual(expect.arrayContaining(["hello", "verified", "success"]));
    expect(types.at(-1)).toBe("success");
  });

  it.each([
    ["before-artifact-rename", "before-artifact-open"],
    ["after-artifact-parent-pinned-before-open", "before-artifact-open"],
    ["verified", "existing"],
  ])("fails closed on an out-of-order %s helper frame", async (targetType, forgedType) => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    let forged = false;

    await expect(new ProjectOutputPublisher({
      artifacts: artifacts(),
      projects,
      testHooks: {
        transformHelperFrame: (frame) => {
          const discriminator = frame.type === "phase" ? frame.phase : frame.type;
          if (discriminator !== targetType || forged) return frame;
          forged = true;
          if (forgedType === "existing") return { type: "existing" };
          return { ...frame, phase: forgedType };
        },
      },
      warning: (warning) => warnings.push(warning),
      workspaces,
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(forged).toBe(true);
    if (targetType !== "verified") {
      await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({ code: "ENOENT" });
    }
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
    "after-artifact-parent-pinned-before-mkdir",
    "after-artifact-parent-pinned-before-open",
    "after-artifact-open-before-write",
  ])("keeps nested artifact mutation in its pinned parent at %s", async (phase) => {
    await bind();
    addArtifact("video/nested/final.mp4", "video-bytes");
    const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-nested-held-"));
    let replaced = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== phase || replaced) return;
        replaced = true;
        const output = join(projectRoot, "生成结果");
        const parent = phase === "after-artifact-parent-pinned-before-mkdir"
          ? join(output, event.temporary_path!, "video")
          : join(output, event.temporary_path!, "video", "nested");
        await rename(parent, `${parent}-held`);
        await symlink(outside, parent, "dir");
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(replaced).toBe(true);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it.each(["before-output-mkdir", "before-temporary-mkdir", "before-artifact-parent-mkdir"])(
    "keeps %s mutation in the helper-held cwd when its public root is reparented",
    async (phase) => {
      await bind();
      addArtifact("video/final.mp4", "video-bytes");
      const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-cwd-held-outside-"));
      const displaced = join(dataRoot, `cwd-held-${phase}`);
      let replaced = false;
      try {
        await expect(publisher(artifacts(), async (event) => {
          if (event.phase !== phase || replaced) return;
          replaced = true;
          const held = phase === "before-output-mkdir" ? projectRoot : join(projectRoot, "生成结果");
          await rename(held, displaced);
          await symlink(outside, held, "dir");
        }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

        expect(replaced).toBe(true);
        expect(await readdir(outside)).toEqual([]);
        if (phase === "before-output-mkdir") {
          expect(await readdir(displaced)).toContain("生成结果");
        }
      } finally {
        await rm(displaced, { force: true, recursive: true });
        await rm(outside, { force: true, recursive: true });
      }
    },
  );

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
      if (event.phase === "before-cleanup-detach" && !replaced) {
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

  it("preserves a public recreation after cleanup detaches the owned final tree", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const final = join(projectRoot, "生成结果", TASK_ID);
    let recreated = false;

    await expect(publisher(artifacts(), async (event) => {
      if (event.phase === "before-stability-check") throw new Error("force cleanup");
      if (event.phase === "after-cleanup-detach" && !recreated) {
        recreated = true;
        await mkdir(final);
        await writeFile(join(final, "replacement.txt"), "replacement");
      }
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(recreated).toBe(true);
    await expect(readFile(join(final, "replacement.txt"), "utf8")).resolves.toBe("replacement");
    expect((await readdir(join(projectRoot, "生成结果"))).some((name) =>
      name.startsWith(`.onepix-recovery-${TASK_ID}-`)
    )).toBe(false);
  });

  it("retries a bounded retained recovery slot before the next publication", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const output = join(projectRoot, "生成结果");
    const final = join(output, TASK_ID);
    await publisher().complete(TASK_ID);
    const retained = join(output, `.onepix-recovery-${TASK_ID}-retained`);
    await rename(final, retained);

    await expect(publisher().complete(TASK_ID)).resolves.toBeUndefined();

    await expect(lstat(retained)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(final, "video", "final.mp4"), "utf8")).resolves.toBe("video-bytes");
  });

  it("rejects over-cap recovery state before traversing any recovery tree", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const output = join(projectRoot, "生成结果");
    await mkdir(output);
    for (const suffix of ["one", "two", "three"]) {
      const recovery = join(output, `.onepix-recovery-${TASK_ID}-${suffix}`);
      await mkdir(recovery);
      await symlink(dataRoot, join(recovery, "must-not-follow"), "dir");
    }

    await expect(publisher().complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });

    expect((await readdir(output)).filter((name) =>
      name.startsWith(`.onepix-recovery-${TASK_ID}-`)
    )).toHaveLength(3);
  });

  it("keeps nested cleanup deletion inside a pinned directory replacement", async () => {
    await bind();
    addArtifact("video/nested/final.mp4", "video-bytes");
    const outside = await mkdtemp(join(tmpdir(), "onepix-project-output-cleanup-held-"));
    let replaced = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase === "before-stability-check") throw new Error("force cleanup");
        if (event.phase !== "after-cleanup-detach" || replaced) return;
        // Cleanup slot names are private and deliberately absent from lifecycle frames;
        // replacing the public entry proves it is never traversed by private cleanup.
        replaced = true;
        const final = join(projectRoot, "生成结果", TASK_ID);
        await mkdir(final);
        await symlink(outside, join(final, "video"), "dir");
      }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

      expect(replaced).toBe(true);
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { force: true, recursive: true });
    }
  });

  it("does not use multi-component unlink or rmdir cleanup mutations", () => {
    expect(projectOutputHelperSource).not.toContain("fs.unlinkSync(child)");
    expect(projectOutputHelperSource).not.toContain("fs.rmdirSync(child)");
    expect(projectOutputHelperSource).toContain("spawnNested(cwd, args, requiredIdentity)");
    expect(projectOutputHelperSource).toContain("expected.dev !== requiredIdentity.dev");
    expect(projectOutputHelperSource).toContain("['list', 'root'], ['entries', 'type'], expectedDirectory");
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

  it("cleans a project relocation before the final commit check", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const newRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-relocated-accept-"));
    let relocated = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== "before-final-commit" || relocated) return;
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
  });

  it("linearizes a project relocation after helper commit checks", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const newRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-after-commit-"));
    let relocateAfterRead = false;
    const repository = {
      create: projects.create.bind(projects),
      get: async (projectId: Parameters<FsProjectRepository["get"]>[0]) => {
        const current = await projects.get(projectId);
        if (relocateAfterRead && current !== undefined) {
          relocateAfterRead = false;
          await projects.relocate(PROJECT_ID, newRoot, current.revision, NOW);
        }
        return current;
      },
      list: projects.list.bind(projects),
      relocate: projects.relocate.bind(projects),
      remove: projects.remove.bind(projects),
      rename: projects.rename.bind(projects),
    };
    try {
      const target = new ProjectOutputPublisher({
        artifacts: artifacts(),
        lifecycle: (event) => {
          if (event.phase === "before-final-commit") relocateAfterRead = true;
        },
        projects: repository,
        warning: (warning) => warnings.push(warning),
        workspaces,
      });
      await expect(target.complete(TASK_ID)).resolves.toBeUndefined();

      expect((await projects.get(PROJECT_ID))!.root_path).toBe(await realpath(newRoot));
      await expect(readFile(
        join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4"),
        "utf8",
      )).resolves.toBe("video-bytes");
      expect(await readdir(newRoot)).toEqual([]);
    } finally {
      await rm(newRoot, { force: true, recursive: true });
    }
  });

  it("rejects a hardlink inserted after earlier verification and before commit", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const outsideLink = join(dataRoot, "before-commit-hardlink.mp4");
    let linked = false;

    await expect(publisher(artifacts(), async (event) => {
      if (event.phase !== "before-final-commit" || linked) return;
      linked = true;
      await link(join(projectRoot, "生成结果", TASK_ID, "video", "final.mp4"), outsideLink);
    }).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    expect(linked).toBe(true);
    await expect(readFile(outsideLink, "utf8")).resolves.toBe("video-bytes");
    await expect(lstat(join(projectRoot, "生成结果", TASK_ID))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("bounds a lifecycle hook that never settles and releases the helper permit", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    await expect(publisher(artifacts(), (event) => {
      if (event.phase === "before-temporary-mkdir") return new Promise<void>(() => undefined);
    }, 20).complete(TASK_ID)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });

    await expect(publisher().complete(TASK_ID)).resolves.toBeUndefined();
  });

  it("enforces one process-wide N/N+1 helper cap and recovers permits", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    const releases: Array<() => void> = [];
    const first = publisher(artifacts(), (event) => event.phase === "project-root-pinned"
      ? new Promise<void>((resolve) => releases.push(resolve))
      : undefined).complete(TASK_ID).catch((error: unknown) => error);
    const second = publisher(artifacts(), (event) => event.phase === "project-root-pinned"
      ? new Promise<void>((resolve) => releases.push(resolve))
      : undefined).complete(TASK_ID).catch((error: unknown) => error);
    for (let attempts = 0; releases.length < 2 && attempts < 100; attempts += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(releases).toHaveLength(2);

    await expect(publisher().complete(TASK_ID)).rejects.toMatchObject({
      code: "PROJECT_OUTPUT_FAILED",
    });
    releases[0]!();
    releases[1]!();
    await Promise.allSettled([first, second]);
    await expect(publisher().complete(TASK_ID)).resolves.toBeUndefined();
  });

  it("does not delete exact pre-existing output when the final commit check becomes stale", async () => {
    await bind();
    addArtifact("video/final.mp4", "video-bytes");
    await publisher().complete(TASK_ID);
    const newRoot = await mkdtemp(join(tmpdir(), "onepix-project-output-existing-stale-"));
    let relocated = false;
    try {
      await expect(publisher(artifacts(), async (event) => {
        if (event.phase !== "before-final-commit" || relocated) return;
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
      if (event.phase === "before-cleanup-detach" && !replaced) {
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
      if (event.phase === "before-cleanup-detach" && !inserted) {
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
