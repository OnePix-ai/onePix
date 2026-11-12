import type { ArtifactStore } from "@onepix/application";
import type { AssetVersionRefV1 } from "@onepix/domain";
import { materialImportRecordSchema, materialSourceOwnerId } from "@onepix/persistence";
import type { NativeManualMaterialService } from "../assets/manual-materials.js";
import { productionBytesDigest, productionDigest } from "../short-drama/files.js";

/** Import the provider's original bytes through the existing global material owner. */
export async function publishFictionalSeriesReference(options: {
  materials: NativeManualMaterialService;
  artifacts: ArtifactStore;
  grant: string;
  createdAt: string;
  bytes: Uint8Array;
  digest: string;
  check(): Promise<void>;
}, signal: AbortSignal): Promise<AssetVersionRefV1> {
  const { materials, artifacts, bytes, digest, check } = options;
  const scope = { kind: "global" } as const;
  const key = productionDigest(["series-fictional-reference", options.grant]).slice(0, 32);
  const operation_id = `material_operation_${key}`, id = `material_import_${key}`;
  const taskId = materialSourceOwnerId(operation_id);
  const name = "儿童冒险 · 虚构角色参考原图";
  if (productionBytesDigest(bytes) !== digest) throw Error("series_supplement_reference_bytes");
  await check();
  signal.throwIfAborted();
  const root_binding = await materials.options.rootBinding(scope);
  const path = "source.png";
  const rows = (await artifacts.list(taskId)).filter(row => row.path === path);
  if (rows.length > 1 || rows.some(row => row.sha256 !== digest || row.size !== bytes.length)) {
    throw Error("series_supplement_reference_bytes");
  }
  const record = rows[0] ?? await artifacts.put({ task_id: taskId, path, kind: "image", bytes, admit: check });
  await materials.options.store.capture(materialImportRecordSchema.parse({
    schema_version: 1, id, operation_id, scope, root_binding, record,
    media_type: "image/png", display_name: "fictional-adventure-reference.png", created_at: options.createdAt,
  }), check);
  const saved = await materials.execute({
    kind: "import", operation_id, handle: id, name,
    description: "方舟 Agent Plan Seedream 5.0 Pro 纯文生图，虚构角色。保留供应商原始 PNG。方舟的同账号可信输入有效期为 30 天。",
  }, { actor: "user", task_scope: scope, operation_id, timestamp: options.createdAt }, signal, check);
  if (saved.kind !== "saved") throw Error("series_supplement_reference_publication");
  const publication = await materials.publications.findPublication(saved.version);
  const manifest = await materials.options.packages.open(publication, signal);
  const entry = manifest.content.kind === "media" ? manifest.entries.find(row => row.id === "media") : undefined;
  if (!entry || entry.digest !== digest || entry.byte_count !== bytes.length ||
      productionBytesDigest(await materials.options.packages.readEntry(publication, entry, signal)) !== digest) {
    throw Error("series_supplement_reference_publication");
  }
  return saved.version;
}
