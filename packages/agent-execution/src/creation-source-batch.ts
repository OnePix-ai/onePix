import { z } from "zod";
import {
  parseCreationDecision, SOURCE_BATCH_FORMATS, sourceBatchSchema, workspaceMutationReceiptSchema, type CreationDecisionV2,
} from "@onepix/agent-contracts";
import {
  assetMediaKindForMime, assetMediaLimits, creationSourceAdoptionOriginSchema, type CreationStateV2,
} from "@onepix/application";
import { projectFileNodeSchema } from "@onepix/contracts";
import { artifactRecordSchema, artifactRefSchema, sha256Schema } from "@onepix/domain";

const statOutput = z.object({
  schema_version: z.literal(1), node: projectFileNodeSchema, sha256: sha256Schema,
}).strict();
const adoptionOutput = z.object({
  schema_version: z.literal(1), artifact: artifactRefSchema, record: artifactRecordSchema,
  origin: z.object({ workspace_adoption: creationSourceAdoptionOriginSchema }).strict(),
  source: z.object({ root_id: z.string(), path: z.string(), digest: sha256Schema }).strict(),
}).strict();

// Only formats creation.source.adopt can materialize, including its canonical JPEG suffix.
const supported = new Map(Object.entries(SOURCE_BATCH_FORMATS));

function sourceFormat(path: string) {
  const extension = /\.([a-z0-9]+)$/iu.exec(path)?.[1]?.toLowerCase();
  const suffix = extension === "jpeg" ? "jpg" : extension;
  const mime = suffix && supported.get(suffix);
  if (!mime) throw Error("source_batch_unsupported_media");
  return { mime, suffix, kind: assetMediaKindForMime(mime) };
}

function decision(value: unknown): CreationDecisionV2 {
  try { return parseCreationDecision(value); }
  catch { throw Error("source_batch_invalid_decision"); }
}

/**
 * The runner authenticates the ordered action/observation pairs. Derive just
 * the next decision from their successful outputs, never a new permission.
 */
export function nextSourceStep(
  plan: { files: readonly { root_id: string; path: string; id: string }[] },
  outputs: readonly unknown[],
  document: CreationStateV2["document"],
  message: string,
): CreationDecisionV2 {
  const parsed = sourceBatchSchema.safeParse({ schema_version: 1, ...plan });
  if (!parsed.success || !Array.isArray(outputs) || outputs.length > parsed.data.files.length * 3)
    throw Error("source_batch_invalid_plan");
  const ids = new Set<string>();
  const adopted = new Set<string>();
  for (const artifact of document.artifacts) {
    ids.add(artifact.id);
    if (artifact.kind !== "text") adopted.add(artifact.content.id);
  }
  const files = parsed.data.files.map(file => {
    if (ids.has(file.id)) throw Error("source_batch_existing_artifact");
    return { ...file, ...sourceFormat(file.path) };
  });
  const base = { schema_version: 2, assistant_message: message };
  const command = (id: string, input: unknown) => decision({ ...base, type: "command", tool: { id, version: "1.0.0" }, input });
  const imports = new Set<string>();
  const bindings = new Set<string>();
  const receipts = new Set<string>();
  const resources = new Map<string, string>();
  const additions: CreationStateV2["document"]["artifacts"] = [];
  let taskId: string | undefined;
  for (const [i, file] of files.entries()) {
    const offset = 3 * i;
    const locator = { schema_version: 1, root_id: file.root_id, path: file.path };
    if (outputs.length === offset) return command("workspace.stat", { ...locator, operation: "stat" });
    const stat = statOutput.safeParse(outputs[offset]);
    if (!stat.success) throw Error("source_batch_invalid_stat");
    const { node, sha256 } = stat.data;
    if (node.kind !== "file" || node.expandable || node.relative_path !== file.path || node.label !== file.path.split("/").at(-1)
        || node.media_type !== undefined && node.media_type !== file.mime || !node.size || node.size > assetMediaLimits[file.kind])
      throw Error("source_batch_stat_mismatch");
    if (outputs.length === offset + 1)
      return command("workspace.import", { ...locator, operation: "import", expected_sha256: sha256 });

    const imported = workspaceMutationReceiptSchema.safeParse(outputs[offset + 1]);
    if (!imported.success) throw Error("source_batch_invalid_import");
    const receipt = imported.data;
    if (receipt.status !== "committed" || receipt.trash_operation_id !== undefined
        || imports.has(receipt.operation_id) || bindings.has(receipt.binding_sha256)
        || receipt.display_name !== undefined && receipt.display_name !== node.label
        || receipt.sha256 !== sha256 || receipt.byte_count !== node.size || receipt.resource?.digest !== sha256
        || taskId !== undefined && receipt.resource.task_id !== taskId)
      throw Error("source_batch_import_mismatch");
    // Task resource storage deduplicates identical content. An ID cannot be
    // rebound to a different digest, size or media type by a later receipt.
    const identity = JSON.stringify([sha256, node.size, file.mime]);
    const previous = resources.get(receipt.resource.id);
    if (previous !== undefined && previous !== identity) throw Error("source_batch_import_mismatch");
    resources.set(receipt.resource.id, identity);
    taskId = receipt.resource.task_id;
    imports.add(receipt.operation_id);
    bindings.add(receipt.binding_sha256);
    if (outputs.length === offset + 2)
      return command("creation.source.adopt", { schema_version: 1, import_operation_id: receipt.operation_id });

    const adoption = adoptionOutput.safeParse(outputs[offset + 2]);
    if (!adoption.success) throw Error("source_batch_invalid_adoption");
    const { artifact, record, source, origin } = adoption.data;
    const adoptionId = origin.workspace_adoption.id;
    if (source.root_id !== file.root_id || source.path !== file.path || source.digest !== sha256
        || artifact.task_id !== taskId || record.task_id !== taskId || artifact.kind !== file.kind || record.kind !== artifact.kind
        || artifact.digest !== sha256 || record.sha256 !== sha256 || record.size !== node.size
        || record.path !== `adopted/${adoptionId}.${file.suffix}`
        || artifact.id !== `art_${adoptionId.slice("adoption_".length)}`
        || adopted.has(artifact.id) || receipts.has(origin.workspace_adoption.receipt_digest))
      throw Error("source_batch_adoption_mismatch");
    adopted.add(artifact.id);
    receipts.add(origin.workspace_adoption.receipt_digest);
    additions.push({ id: file.id, revision: 1, kind: artifact.kind, content: artifact, digest: artifact.digest, dependencies: [] });
  }
  return decision({
    ...base, type: "revise_document",
    document: { ...document, revision: document.revision + 1, artifacts: [...document.artifacts, ...additions] },
  });
}
