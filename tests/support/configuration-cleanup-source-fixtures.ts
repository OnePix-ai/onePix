import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalAgentJson, recordFileName } from "../../packages/persistence/src/agent-record-file.js";

/** Serialized recovery fixtures, never an active resource writer or admission. */
export async function seedOriginalLibraryRecord(root: string, record: { readonly id: string }): Promise<string> {
  const directory = join(root, "managed-libraries");
  await mkdir(directory, { recursive: true });
  const path = join(directory, recordFileName(record.id));
  const digest = createHash("sha256").update(canonicalAgentJson(record)).digest("hex");
  await writeFile(path, JSON.stringify({ schema_version: 1, digest, record }) + "\n", { mode: 0o600 });
  return path;
}

export async function seedOriginalStyleIndex(root: string, styles: readonly unknown[]): Promise<string> {
  await mkdir(root, { recursive: true });
  const path = join(root, "render-styles.json");
  await writeFile(path, JSON.stringify({ styles, version: "1.0" }) + "\n", { mode: 0o600 });
  return path;
}
