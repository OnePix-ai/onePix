import { productEntryNativeFixture } from "../../../tests/support/product-entry-native-fixture.js";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { taskIdSchema, projectIdSchema, type TaskWorkspaceRecordV1 } from "@onepix/domain";
import { FsArtifactStore, FsProjectOutputIntentStore, FsProjectRepository, FsTaskWorkspaceStore } from "@onepix/persistence";
import { NativeFsGuardClient } from "../src/native-fs-guard/client.js";
import { nativeFsGuardRuntimeTargetSchema } from "../src/native-fs-guard/manifest.js";
import { ProjectOutputPublisher } from "../src/utility/project-output-publisher.js";

// Run only against the root-coordinated, independently reviewed packaged manifest.
// A cargo debug executable is not a resolver artifact and cannot satisfy this boundary.
const resourcesRoot = process.env.ONEPIX_PUBLISHER_NATIVE_RESOURCES_ROOT;
const roots: string[] = [];
const NOW = "2026-09-12T00:00:00.000Z";
const clock = { now: () => new Date(NOW) };
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe.skipIf(resourcesRoot === undefined)("ProjectOutputPublisher reviewed native integration", () => {
  it.each(["project", "global"] as const)("publishes two %s runs under one owner and retains occupied targets", async (scope) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-native-publisher-")));
    roots.push(root);
    const outputRoot = join(root, "workspace");
    const tasksRoot = join(root, "tasks");
    const leaseRoot = join(root, "leases");
    await mkdir(outputRoot); await mkdir(tasksRoot); await mkdir(leaseRoot);
    const outputOwner = taskIdSchema.parse(`task_${"o".repeat(26)}`);
    const projectId = projectIdSchema.parse(`project_${"p".repeat(26)}`);
    const ownerRoot = join(outputRoot, "onepix-output", outputOwner);
    await mkdir(ownerRoot, { recursive: true });
    await writeFile(join(ownerRoot, "notes.txt"), "existing process notes");
    const legacyPath = join(outputRoot, "生成结果", outputOwner, "old.mp4");
    await mkdir(join(outputRoot, "生成结果", outputOwner), { recursive: true });
    await writeFile(legacyPath, "original media");
    const nativeBinding = await productEntryNativeFixture(outputRoot);
    const projects = new FsProjectRepository(join(root, "projects"));
    const project = await projects.create({ schema_version: 1, project_id: projectId, display_name: "onePix", root_path: outputRoot, root_identity: nativeBinding.globalRootIdentity, created_at: NOW, updated_at: NOW });
    const workspaces = new FsTaskWorkspaceStore(tasksRoot);
    const artifacts = new FsArtifactStore(tasksRoot, clock);
    const intents = new FsProjectOutputIntentStore(tasksRoot, clock);
    const ownerWorkspace: TaskWorkspaceRecordV1 = { schema_version: 1, task_id: outputOwner, output_policy: scope,
      ...(scope === "project" ? { project_id: projectId } : {}), display_title: "onePix", created_at: NOW, updated_at: NOW };
    await workspaces.create(ownerWorkspace);
    const nativeClient = new NativeFsGuardClient({ executionMode: "packaged", leaseRoot, resourcesRoot: resourcesRoot!, target: nativeFsGuardRuntimeTargetSchema.parse(`${process.platform}-${process.arch}`) });
    const publisher = new ProjectOutputPublisher({ globalRootIdentity: async () => nativeBinding.globalRootIdentity, artifacts, intents, nativeClient, projects, workspaces, globalWorkspaceRoot: outputRoot,
      outputOwner: { resolve: async () => ({ output_owner_task_id: outputOwner, workspace: ownerWorkspace,
        expected_root_identity: nativeBinding.globalRootIdentity, expected_root_revision: scope === "project" ? project.revision : 0 }) } });
    for (const suffix of ["a", "b", "c"]) {
      const taskId = taskIdSchema.parse(`task_${suffix.repeat(26)}`);
      await workspaces.create({ ...ownerWorkspace, task_id: taskId });
      const manifest = JSON.stringify({ schema_version: 1, task_id: taskId, artifacts: ["video/final.mp4"] });
      const bytes = new TextEncoder().encode(manifest);
      await artifacts.put({ task_id: taskId, path: "manifest.json", kind: "manifest", bytes });
      await artifacts.put({ task_id: taskId, path: "video/final.mp4", kind: "video", bytes: new TextEncoder().encode(`media-${suffix}`) });
      const finalRoot = join(ownerRoot, "media", taskId);
      if (suffix === "c") {
        await mkdir(finalRoot, { recursive: true }); await writeFile(join(finalRoot, "owned.txt"), "do not replace");
        await expect(publisher.complete(taskId)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
        await expect(publisher.complete(taskId)).rejects.toMatchObject({ code: "PROJECT_OUTPUT_FAILED" });
        expect(await readFile(join(finalRoot, "owned.txt"), "utf8")).toBe("do not replace");
        expect((await intents.load(taskId))?.state).toBe("retained");
      } else {
        if (scope === "project" && suffix === "a") {
          // Model another CLI finishing in this project. Hold a real native
          // lease until the first publication attempt has had time to start.
          const competing = await nativeClient.acquireLease({ projectId });
          const release = delay(750).then(() => competing.release());
          try {
            await publisher.complete(taskId);
          } finally {
            await release;
          }
        } else {
          await publisher.complete(taskId);
        }
        const originalIntent = await intents.load(taskId);
        await publisher.complete(taskId); // exact probe, same original attempt/bytes
        expect(await intents.load(taskId)).toEqual(originalIntent);
        expect(await readFile(join(finalRoot, "manifest.json"), "utf8")).toBe(manifest);
        expect(await readFile(join(finalRoot, "video/final.mp4"), "utf8")).toBe(`media-${suffix}`);
        expect(originalIntent).toMatchObject({ task_id: taskId, output_owner_task_id: outputOwner, state: "committed" });
      }
      const storedBytes = await artifacts.get(taskId, "manifest.json");
      expect(storedBytes).toBeDefined();
      expect(Array.from(storedBytes!)).toEqual(Array.from(bytes));
    }
    expect(await readFile(join(ownerRoot, "notes.txt"), "utf8")).toBe("existing process notes");
    expect(await readFile(legacyPath, "utf8")).toBe("original media");
    expect(await readFile(join(ownerRoot, "media", `task_${"a".repeat(26)}`, "video/final.mp4"), "utf8")).toBe("media-a");
  });
});
