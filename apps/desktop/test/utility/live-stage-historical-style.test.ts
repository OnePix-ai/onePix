import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { FileCreationAdmissionStore, FileCreationSessionStore, FilePipelineRunCompositionStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, FsArtifactStore, TaskResourceStore } from "@onepix/persistence";
import { FfmpegRuntimeResolver } from "@onepix/media/node";
import { ImmutableTemplateBundleLoader } from "@onepix/resources/node";
import { createDesktopCompositionHost } from "../../src/utility/composition/host.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { desktopCreationResourcePolicyKeys } from "../../src/utility/resources/creation-access.js";
const fixture = process.env.ONEPIX_HISTORICAL_STYLE_PROFILE;
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
it.skipIf(!fixture)("verifies actual retained neutral r0 scene receipts through the current packaged owner without rendering", async () => {
  const originalRoot = resolve(fixture!);
  const root = join(originalRoot, "app-profile/home/.onepix/data/agent");
  const tasksRoot = join(originalRoot, "app-profile/home/.onepix/data/tasks");
  const evidence = JSON.parse(await readFile(join(originalRoot, "output/approved-completed.json"), "utf8"));
  const owner = await new FilePipelineRunCompositionStore(root).get(evidence.summary.owner);
  expect(owner).toBeDefined();
  const renderRoot = join(root, "style-render-attempts-v1");
  const records = await Promise.all((await readdir(renderRoot)).filter(name => name.endsWith(".json")).map(async name => ({ name, digest: sha(await readFile(join(renderRoot, name))) })));
  const clock = { now: () => new Date("2026-09-19T00:00:00Z") };
  const tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot);
  const artifacts = new FsArtifactStore(tasksRoot, clock), resources = new TaskResourceStore(tasksRoot);
  const resourcesRoot = resolve("resources");
  const sources = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot, policyKeys: desktopCreationResourcePolicyKeys });
  const runtime = await new FfmpegRuntimeResolver().resolve({ isPackaged: false, repositoryRoot: resolve(".") });
  const readPins: unknown[] = [];
  const forbidden = () => { throw Error("Historical verification must not render or generate a new identity"); };
  const host = createDesktopCompositionHost({ root, tasksRoot, utilityRoot: join(originalRoot, "output/media"), tasks, workspaces, checkpoints, artifacts, resources, runtime,
    runtimeResolver: async () => runtime, styles: { get: sources.repositories.style.get.bind(sources.repositories.style), readRevision: async (context, ref) => { readPins.push(ref); return sources.repositories.style.readRevision(context, ref); } },
    catalog: sources.catalog, files: sources.files, packagedResourcesRoot: resourcesRoot, managedPlaneRoot: join(originalRoot, "managed"), bridge: { render: forbidden },
    ids: { nextRenderRequestId: forbidden, nextCorrelationId: forbidden }, clock, recipeBundles: new ImmutableTemplateBundleLoader(resourcesRoot), admissions: new FileCreationAdmissionStore(root), sessions: new FileCreationSessionStore(root) });
  const signal = new AbortController().signal;
  const document = await host.fullPipeline.readCompletedWork(owner!.run.task_id, signal);
  const prepared = await host.fullPipeline.options.styleScenes!.prepare(owner!, async active => {
    expect(await host.fullPipeline.readCompletedWork(owner!.run.task_id, active)).toEqual(document);
  }, signal);
  expect(prepared.scenes).toHaveLength(document.shots.length);
  expect(readPins.length).toBeGreaterThan(0);
  expect(readPins.every(ref => JSON.stringify(ref) === JSON.stringify(owner!.styles[0]))).toBe(true);
  expect((await readdir(renderRoot)).filter(name => name.endsWith(".json")).sort()).toEqual(records.map(item => item.name).sort());
  for (const record of records) expect(sha(await readFile(join(renderRoot, record.name)))).toBe(record.digest);
  await writeFile(resolve(".superpowers/sdd/2026-09-07-creation-entry-integration/live-stage-ui/diagnostics/historical-style-actual.json"), JSON.stringify({ owner: owner!.id, styles: owner!.styles, readPins, scenes: prepared.scenes, originalRenderRecords: records }, null, 2));
}, 180000);
