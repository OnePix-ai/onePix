import { createHash } from "node:crypto";
import { link, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileMaterialManagementStore, materialSourceOwnerId } from "@onepix/persistence";
import { assetFixtureByteHash, assetFixtureHash } from "../../application/test/asset-adoption-fixture.js";
import { publishedAssetFixture } from "../../persistence/test/asset-publication-fixture.js";
import { createCliMaterialFiles, readKnowledgeSource, readSkillArchive, writeSkillArchive } from "../src/cli-library-files.js";
import { writeSkillArchive as pack } from "../src/internal/utility/resources/skill-archive.js";

const archive = async (text = "Example") => Buffer.from(await pack(
  `---\nname: test-skill\ndescription: For test imports.\n---\n${text}\n`, [],
));

describe("CLI library file transfer", () => {
  let root: string;
  beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), "onepix-library-"))); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("carries the exact bytes and only the basename of an authorized text or subtitle source", async () => {
    const name = "场景 01.VTT";
    const path = join(root, name);
    const bytes = Buffer.from("\ufeffWEBVTT\r\n\r\n第一个镜头\r\n");
    await writeFile(path, bytes);
    expect(await readKnowledgeSource(path)).toEqual({ display_name: name, base64: bytes.toString("base64") });
    await writeFile(path, "x".repeat(262_144));
    expect((await readKnowledgeSource(path)).display_name).toBe(name);
    await writeFile(path, "x".repeat(262_145));
    await expect(readKnowledgeSource(path)).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
  });

  it("rejects unsafe paths and redacts host errors before returning them to the command", async () => {
    const path = join(root, "secret.txt");
    await expect(readKnowledgeSource(path)).rejects.toMatchObject({
      code: "LIBRARY_FILE_UNAVAILABLE", message: "LIBRARY_FILE_UNAVAILABLE",
    });
    await writeFile(path, "");
    await expect(readKnowledgeSource(path)).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    await writeFile(path, "text");
    await symlink(path, join(root, "alias.md"));
    await link(path, join(root, "copy.md"));
    for (const input of ["secret.txt", join(root, "alias.md"), path, join(root, "unknown.docx")]) {
      await expect(readKnowledgeSource(input)).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    }
  });

  it("imports .skill or .zip bytes within the desktop archive bound", async () => {
    const path = join(root, "中文技能.skill");
    const bytes = await archive();
    await writeFile(path, bytes);
    expect(await readSkillArchive(path)).toBe(bytes.toString("base64"));
    await writeFile(path, Buffer.alloc(6 * 1024 * 1024 + 1));
    await expect(readSkillArchive(path)).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    await expect(readSkillArchive("relative.zip")).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    await expect(readSkillArchive(join(root, "other.bin"))).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
  });

  it("commits a verified export once and never replaces a competing archive", async () => {
    const path = join(root, "中文技能.zip");
    const bytes = await archive();
    const receipt = { byte_count: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const encoded = bytes.toString("base64");
    expect(await writeSkillArchive(path, encoded)).toEqual(receipt);
    const original = await stat(path);
    expect(await readSkillArchive(path)).toBe(encoded);
    expect(await writeSkillArchive(path, encoded)).toEqual(receipt);
    expect((await stat(path)).ino).toBe(original.ino);
    await expect(writeSkillArchive(path, (await archive("Changed")).toString("base64")))
      .rejects.toMatchObject({ code: "LIBRARY_DESTINATION_EXISTS" });
    expect(await readFile(path)).toEqual(bytes);
    expect(await readdir(root)).toEqual(["中文技能.zip"]);
  });

  it("reconciles simultaneous identical exports against one committed file", async () => {
    const path = join(root, "retry.zip");
    const bytes = await archive();
    const results = await Promise.allSettled([1, 2, 3].map(() => writeSkillArchive(path, bytes.toString("base64"))));
    for (const result of results) {
      expect(result).toMatchObject({ status: "fulfilled", value: { byte_count: bytes.length } });
    }
    expect(await readFile(path)).toEqual(bytes);
    expect(await readdir(root)).toEqual(["retry.zip"]);
  });

  it("exposes neither a partial archive nor a write through a symlink", async () => {
    const path = join(root, "out.zip");
    const other = join(root, "existing.zip");
    const encoded = (await archive()).toString("base64");
    await expect(writeSkillArchive(path, encoded + "!")).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    await expect(writeSkillArchive(path + sep, encoded)).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    await expect(writeSkillArchive(path, encoded, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(root)).toEqual([]);
    await writeFile(other, "existing");
    await symlink(other, path);
    await expect(writeSkillArchive(path, encoded)).rejects.toMatchObject({ code: "LIBRARY_DESTINATION_EXISTS" });
    expect(await readFile(other, "utf8")).toBe("existing");
    expect((await readdir(root)).sort()).toEqual(["existing.zip", "out.zip"]);
  });
});

function materialOptions(fixture: Awaited<ReturnType<typeof publishedAssetFixture>>) {
  return {
    root: fixture.root, artifacts: fixture.artifacts, native: fixture.native.nativeSource,
    storage: fixture.managedStorage, clock: { now: () => new Date("2026-10-28T00:00:00Z") },
    authorizeScope: async () => undefined,
  };
}

it("stages an authorized source under the material operation and verifies it on replay", async () => {
  const fixture = await publishedAssetFixture();
  try {
    const options = materialOptions(fixture);
    const files = createCliMaterialFiles(options);
    const scope = { kind: "project" as const, project_id: `project_${"p".repeat(26)}` };
    const operation_id = `material_operation_${"a".repeat(32)}`;
    const path = join(fixture.root, "说明.txt");
    const request = { scope, operation_id, path };
    await writeFile(path, "Original text");
    const picked = await files.pick(request);
    expect(picked).toMatchObject({ kind: "picked", name: "说明.txt", media_type: "text/plain", byte_count: 13 });
    const stored = await new FileMaterialManagementStore(fixture.root).imported(picked.handle);
    expect(stored).toMatchObject({ scope, operation_id, record: { task_id: materialSourceOwnerId(operation_id) } });
    expect(await createCliMaterialFiles(options).pick(request)).toEqual(picked);
    await writeFile(path, "Changed text!");
    await expect(files.pick(request)).rejects.toMatchObject({ code: "LIBRARY_FILE_CHANGED" });
    expect(new TextDecoder().decode(await fixture.artifacts.getVerified(stored!.record))).toBe("Original text");
    const alias = join(fixture.root, "alias.txt");
    await symlink(path, alias);
    await expect(files.pick({ ...request, path: alias })).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    const denied = createCliMaterialFiles({ ...options, authorizeScope: async () => { throw Error("scope_denied"); } });
    await expect(denied.pick(request)).rejects.toMatchObject({ code: "LIBRARY_FILE_UNAVAILABLE" });
    await expect(files.pick({ ...request, path: "relative.txt" })).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    await writeFile(path, Buffer.from([255]));
    await expect(files.pick({ ...request, operation_id: `material_operation_${"b".repeat(32)}` }))
      .rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 60_000);

it("previews only declared media ranges of an unchanged, authorized publication", async () => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const fixture = await publishedAssetFixture(asset => {
    asset.bytes.front = new Uint8Array(bytes);
    const entry = asset.manifest.entries.find(row => row.id === "front")!;
    entry.digest = assetFixtureByteHash(bytes);
    entry.byte_count = bytes.length;
    asset.publication.version = { ...asset.manifest.asset, digest: assetFixtureHash(asset.manifest) };
  });
  try {
    const options = materialOptions(fixture);
    const files = createCliMaterialFiles(options);
    const { version } = fixture.publication;
    const request = { scope: version.scope, version };
    expect(await files.scopes()).toEqual({ kind: "scopes", project_ids: [] });
    expect(await files.preview({ ...request, offset: 1, limit: 3 })).toEqual({
      schema_version: 1, version, entry_id: "front", media_type: "image/png", offset: 1,
      byte_count: bytes.length, sha256: assetFixtureByteHash(bytes), data_base64: "UE5H", next_offset: 4,
    });
    expect(await files.preview({ ...request, entry_id: "front", offset: 4 })).toMatchObject({
      data_base64: bytes.subarray(4).toString("base64"), next_offset: null,
    });
    expect(await files.preview({ ...request, entry_id: "definition" })).toEqual({ kind: "none" });
    const document = await files.readFile({ ...request, entry_id: "definition", limit: 1 });
    expect(document).toMatchObject({ entry_id: "definition", offset: 0, next_offset: 1 });
    await expect(files.readFile({ ...request, entry_id: "../not-in-manifest" })).rejects.toMatchObject({ code: "LIBRARY_FILE_UNAVAILABLE" });
    for (const range of [{ offset: -1 }, { limit: 1_048_577 }, { offset: bytes.length + 1 }]) {
      await expect(files.preview({ ...request, ...range })).rejects.toMatchObject({ code: "LIBRARY_FILE_INVALID" });
    }
    const project = { kind: "project" as const, project_id: `project_${"q".repeat(26)}` };
    await expect(files.preview({ ...request, scope: project })).rejects.toMatchObject({ code: "LIBRARY_FILE_UNAVAILABLE" });
    await expect(files.preview({ ...request, entry_id: "absent" })).rejects.toMatchObject({ code: "LIBRARY_FILE_UNAVAILABLE" });
    const revoked = createCliMaterialFiles({ ...options, authorizeScope: async () => { throw Error("scope_denied"); } });
    await expect(revoked.preview(request)).rejects.toMatchObject({ code: "LIBRARY_FILE_UNAVAILABLE" });
    await writeFile(join(fixture.tasksRoot, fixture.publication.publication_task_id, "front.png"), Buffer.alloc(bytes.length));
    await expect(files.preview(request)).rejects.toMatchObject({ code: "LIBRARY_FILE_CHANGED" });
    await expect(files.readFile(request)).rejects.toMatchObject({ code: "LIBRARY_FILE_CHANGED" });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 60_000);
