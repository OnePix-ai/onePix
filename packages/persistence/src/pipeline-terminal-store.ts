import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { pipelineTerminalRecordSchema, type PipelineTerminalRecord } from "@onepix/application";
import { getExistingAgentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "pipeline-terminal-captures-v1";
const idSchema = z.string().min(1).max(256);
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
function validate(raw: unknown): PipelineTerminalRecord {
  const record = pipelineTerminalRecordSchema.parse(raw), capture = record.capture;
  if (digest(capture) !== record.capture_digest || digest(capture.request) !== capture.request_digest || capture.checkpoint.original_request && digest(capture.checkpoint.original_request) !== capture.request_digest) throw Error("pipeline_terminal_original_digest_mismatch");
  return record;
}
/** Exact pre-completion capture is not itself proof that the run reached completed. */
export class FilePipelineTerminalStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  async get(rawId: string) {
    const id = idSchema.parse(rawId), directory = await getExistingAgentRecordNamespaceReference(this.root, namespace), name = recordFileName(id);
    if (directory === undefined) return undefined;
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw Error("pipeline_terminal_owner_quarantined");
    return readAgentRecord(this.root, namespace, id, validate, value => value.id, directory.identity);
  }
  async admit(raw: PipelineTerminalRecord) {
    const value = validate(raw);
    return withAgentRecordLease(this.root, namespace, value.id, async () => {
      const previous = await this.get(value.id);
      if (previous) {
        if (canonicalAgentJson(previous) !== canonicalAgentJson(value)) throw Error("pipeline_terminal_owner_conflict");
        return previous;
      }
      await writeAgentRecord(this.root, namespace, value.id, value);
      return value;
    });
  }
}
