import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buffer } from "node:stream/consumers";
import { unwrapResource } from "@onepix/application";
import { utilityCommandSchema, type UtilityEvent } from "@onepix/contracts";
import { type ResourceRevisionRef } from "@onepix/domain";
import { SkillResourceOwner, skillResourceBodySchema } from "@onepix/library-management";
import { FileResourceAttachmentStore, FileResourceIntentAdmissionStore, FileResourceOwnerRepository } from "@onepix/persistence";
import { expect, it } from "vitest";
import { ZipFile } from "yazl";
import { DesktopTaskResourceService } from "../../src/utility/resources/task-selection-service.js";
import type { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { canonicalAgentJson } from "../../../../packages/persistence/src/agent-record-file.js";
import { exportSkillArchive } from "../../../../packages/node-engine/src/internal/utility/resources/skill-archive-library.js";
import { loadPackagedCreationResources } from "../../../../packages/node-engine/src/internal/utility/resources/packaged-inventory.js";
import { readSkillArchive } from "../../../../packages/node-engine/src/internal/utility/resources/skill-archive.js";

const markdown = "---\nname: 3d-storyboard\ndescription: >-\n  Review shots\n  and continuity.\nlicense: LICENSE.txt\nmetadata:\n  author: example\nallowed-tools: Bash\n---\nReview adjacent shots.\n";
const files = {
  "SKILL.md": Buffer.from(markdown),
  "references/checklist.md": Buffer.from("# Check camera continuity"),
  "assets/example.bin": Buffer.from([0, 253, 255]),
  "scripts/inspect.sh": Buffer.from("#!/bin/sh\nprintf 'example'\n"),
  "LICENSE.txt": Buffer.from("Sample license"),
};

async function fixtureZip() {
  const zip = new ZipFile();
  for (const [path, contents] of Object.entries(files)) zip.addBuffer(contents, `3d-storyboard/${path}`);
  zip.end();
  return buffer(zip.outputStream);
}

it("round-trips a standard skill through the authenticated library with inert scripts and exact revisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-skill-archive-"));
  const scope = { kind: "global" } as const;
  const timestamp = "2026-11-24T00:00:00.000Z";
  const context = { actor: "user" as const, task_scope: scope, allow_global: true, timestamp, operation_id: "resource_operation_skill_edit" };
  const isSystemId = () => false;
  const schemaOptions = { root, kind: "skill" as const, body: skillResourceBodySchema, isSystemId };
  const repository = new FileResourceOwnerRepository(schemaOptions);
  const attachments = new FileResourceAttachmentStore({ root, isSystemId });
  const admissions = new FileResourceIntentAdmissionStore(schemaOptions);
  const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
  const skill = { repository, admissions, isSystemId, digests: { digest: async (value: unknown) => bytesDigest.digest(Buffer.from(canonicalAgentJson(value))) } };
  const host = { ownerDependencies: { skill }, repositories: { skill: repository }, files: attachments, bytesDigest, inventory: { isSystemId } } as unknown as Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  const owner = new SkillResourceOwner({ ...skill, bytesDigest, files: attachments, runtime: { snapshot: async () => { throw Error("Import must not execute the skill"); } } });
  const events: UtilityEvent[] = [];
  const service = new DesktopTaskResourceService({ sources: async () => host, resolve: async () => scope, emit: event => events.push(event) });
  let sequence = 0;
  async function invoke(input: object, operation: string) {
    await service.handle(utilityCommandSchema.parse({ schema_version: 1, type: "task-resources.request", request_id: `task_resource_request_${String(++sequence).padStart(26, "0")}`, operation_id: `resource_operation_${operation}`, timestamp, scope, input: { target: { kind: "workspace" }, ...input } }));
    return events.at(-1);
  }
  try {
    const bytes = await fixtureZip();
    const input = { kind: "import_skill", base64: bytes.toString("base64") };
    const event = await invoke(input, "skill_import");
    if (event?.type === "task-resources.failed") throw Error(`Import failed with ${event.code}`);
    expect(event).toMatchObject({ type: "task-resources.result", result: { kind: "import_skill", descriptor: { name: "3d-storyboard", origin: "user", status: { effective_ref: null } } } });
    if (event?.type !== "task-resources.result" || event.result.kind !== "import_skill") throw Error("Expected imported skill descriptor");
    const ref: ResourceRevisionRef = event.result.descriptor.ref;
    const stored = unwrapResource(await repository.readRevision(context, ref))!;
    expect(stored.body.manifest).toMatchObject({ description: "Review shots and continuity.", permissions: { scripts: false }, dependencies: { commands: [] } });
    expect(stored.body.files.map(file => file.path).sort()).toEqual(["assets/example.bin", "references/checklist.md"]);
    expect(stored.body.markdown).not.toContain("allowed-tools");
    expect(await invoke(input, "skill_import")).toMatchObject({ result: { descriptor: { ref } } });
    expect(await invoke(input, "skill_duplicate")).toMatchObject({ type: "task-resources.failed", code: "name_conflict" });
    expect(await invoke({ kind: "import_skill", base64: Buffer.from("bad archive").toString("base64") }, "skill_invalid")).toMatchObject({ type: "task-resources.failed", code: "invalid_archive" });

    const fields = { name: "3d-storyboard", summary: "A revised method", applicability: { stages: [], tags: [], languages: [], condition: "" } };
    const update = unwrapResource(await owner.mutate(context, { schema_version: 1, action: "update", identity: { kind: "skill", id: ref.id, scope }, expected_revision: ref.revision, fields, body: { ...stored.body, markdown: stored.body.markdown.replace("Review adjacent shots.", "Compare the cut edges.") }, reason: "Edit imported instructions" }));
    for (const [version, expectedText] of [[ref, "Review adjacent shots."], [update.receipt.resource_ref!, "Compare the cut edges."]] as const) {
      const exported = await invoke({ kind: "export_skill", ref: version }, `skill_export_${version.revision}`);
      expect(exported).toMatchObject({ result: { kind: "export_skill", name: "3d-storyboard" } });
      if (exported?.type !== "task-resources.result" || exported.result.kind !== "export_skill") throw Error("Expected skill export");
      const archive = await readSkillArchive(Buffer.from(exported.result.base64, "base64"));
      expect(archive.markdown).toContain(expectedText);
      expect(archive.markdown).toContain("allowed-tools: Bash");
      expect(archive.markdown).toContain("license: LICENSE.txt");
      for (const [path, bytes] of Object.entries(files).filter(([path]) => path !== "SKILL.md")) {
        expect(Buffer.from(archive.files.find(file => file.path === path)!.bytes)).toEqual(bytes);
      }
    }
    expect(await invoke({ kind: "export_skill", ref: { ...ref, digest: "f".repeat(64) } }, "skill_export_wrong_digest")).toMatchObject({ type: "task-resources.failed", code: "validation_failed" });
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("exports the packaged FFmpeg skill as an Agent Skills ZIP", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-packaged-skill-zip-"));
  try {
    const inventory = await loadPackagedCreationResources({ root, resourcesRoot: resolve("resources") });
    const id = (await inventory.headers()).find(item => item.metadata.ref.kind === "skill" && item.metadata.ref.id === "ffmpeg")?.metadata.ref;
    if (!id) throw Error("Packaged FFmpeg skill not found");
    const repo = new FileResourceOwnerRepository({ root, kind: "skill", body: skillResourceBodySchema, ...inventory.repositoryOptions("skill", skillResourceBodySchema) });
    const context = { actor: "user" as const, task_scope: id.scope, allow_global: true, timestamp: "2026-11-24T00:00:00.000Z", operation_id: "resource_operation_export_packaged_ffmpeg" };
    const exported = await exportSkillArchive({ host: { repositories: { skill: repo }, files: inventory.files, bytesDigest: { digest: async bytes => createHash("sha256").update(bytes).digest("hex") } }, context, ref: id, check: async () => {} });
    expect(exported.name).toBe("ffmpeg");
    const archive = await readSkillArchive(Buffer.from(exported.base64, "base64"));
    expect(archive.markdown).toContain("creation.media.inspect");
    expect(archive.files.map(file => file.path)).not.toContain("references/onepix-package-source.json");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
