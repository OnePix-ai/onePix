import { creationFixture } from "../../application/test/creation-fixture.js";

const media = [
  ["jpeg", "image/jpeg", "image", "jpg"],
  ["wav", "audio/wav", "audio", "wav"],
  ["mp4", "video/mp4", "video", "mp4"],
  ["png", "image/png", "image", "png"],
  ["m4a", "audio/mp4", "audio", "m4a"],
  ["webm", "video/webm", "video", "webm"],
  ["mp3", "audio/mpeg", "audio", "mp3"],
  ["webp", "image/webp", "image", "webp"],
] as const;

/** Matches ProjectFileService.statRelative, WorkspaceHost import and creation.source.adopt output. */
export function sourceBatchFixture(count = 2) {
  const document = creationFixture();
  const message = "准备本地素材";
  const sources = Array.from({ length: count }, (_, i) => {
    const [extension, media_type, kind, target] = media[i % media.length]!;
    const label = `素材-${i}.${extension}`;
    const file = { root_id: "root_project", path: `shots/${label}`, id: `source_${i}` };
    const key = (i + 10).toString(16).padStart(26, "0");
    const sha256 = key.padStart(64, "a");
    const size = 1024 + i;
    const task_id = "task_fixture";
    const stat = {
      schema_version: 1, sha256,
      node: { schema_version: 1, kind: "file", label, relative_path: file.path, node_id: `project_node_${key}`, expandable: false, size, media_type },
    };
    const imported = {
      schema_version: 1, status: "committed", operation_id: key.padStart(64, "b"), binding_sha256: key.padStart(64, "c"),
      sha256, byte_count: size, display_name: label,
      resource: { schema_version: 1, id: `res_${key}`, digest: sha256, task_id },
    };
    const adopted = {
      schema_version: 1,
      artifact: { schema_version: 1, id: `art_${key}`, kind, digest: sha256, task_id },
      record: { schema_version: 1, path: `adopted/adoption_${key}.${target}`, task_id, kind, sha256, size, created_at: "2026-10-01T00:00:00Z" },
      origin: { workspace_adoption: { id: `adoption_${key}`, receipt_digest: key.padStart(64, "d") } },
      source: { root_id: file.root_id, path: file.path, digest: sha256 },
    };
    return { file, stat, imported, adopted };
  });
  const plan = { schema_version: 1 as const, files: sources.map(s => s.file) };
  const outputs = sources.flatMap(s => [s.stat, s.imported, s.adopted]);
  return { plan, outputs, document, message, sources };
}
