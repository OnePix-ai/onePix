import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";
import { pipelineStyleChoiceSchema, type PipelineStyleChoice, systemStylePreparationSchema, systemStylePreparationTaskSchema, systemStylePreparationFenceSchema, type SystemStylePreparation, type SystemStylePreparationTask, type SystemStylePreparationFence } from "@onepix/application";
import { getExistingAgentRecordNamespaceReference, canonicalAgentJson, readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";
const namespace = "system-style-preparations-v1";
const idSchema = z.string().min(1).max(256);
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalAgentJson(a) === canonicalAgentJson(b);
function validate(raw: unknown) {
  const value = systemStylePreparationSchema.parse(raw);
  if (hash({ binding: value.availability.binding, context: value.availability.context }) !== value.availability.admission_digest || "request" in value.first_trigger && hash(value.first_trigger.request) !== value.first_trigger.request_digest) throw Error("system_style_original_digest_mismatch");
  return value;
}
export class FileSystemStylePreparationStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  async #read<T>(raw: string, parse: (value: unknown) => T, key: (value: T) => string) {
    const id = idSchema.parse(raw), directory = await getExistingAgentRecordNamespaceReference(this.root, namespace), name = recordFileName(id);
    if (directory === undefined) return undefined;
    if ((await readdir(directory.path)).some(entry => entry.startsWith(`${name}.`) && entry.endsWith(".bad"))) throw Error("system_style_preparation_quarantined");
    return readAgentRecord(this.root, namespace, id, parse, key, directory.identity);
  }
  get(id: string) { return this.#read(id, validate, value => value.availability.context.operation_id); }
  async admit(raw: SystemStylePreparation) {
    const value = validate(raw), id = value.availability.context.operation_id;
    return withAgentRecordLease(this.root, namespace, id, async () => {
      const previous = await this.get(id);
      if (previous && (!same(previous.availability, value.availability) || previous.policy !== value.policy || previous.lifetime_ms !== value.lifetime_ms)) throw Error("system_style_original_owner_conflict");
      if (!previous) await writeAgentRecord(this.root, namespace, id, value);
      return previous ?? value;
    });
  }
  getChoice(id: string) { return this.#read(`${id}:choice`, value => pipelineStyleChoiceSchema.parse(value), value => `${value.id}:choice`); }
  async choose(raw: PipelineStyleChoice) {
    const value = pipelineStyleChoiceSchema.parse(raw), key = `${value.id}:choice`;
    if (hash(value.request) !== value.request_digest || value.request.pipeline_id !== value.run.pipeline_id || value.request.pipeline_version !== value.run.pipeline_version || (value.policy.kind === "system-default" && !same(value.policy.binding.ref, value.style) || value.policy.kind === "catalog-default" && !same(value.policy.binding.target, value.style))) throw Error("pipeline_style_choice_original_mismatch");
    return withAgentRecordLease(this.root, namespace, key, async () => {
      const previous = await this.getChoice(value.id);
      if (previous && !same(previous, value)) throw Error("pipeline_style_choice_conflict");
      if (!previous) await writeAgentRecord(this.root, namespace, key, value);
      return previous ?? value;
    });
  }
  getTask(id: string) { return this.#read(`${id}:task`, value => systemStylePreparationTaskSchema.parse(value), value => `${value.operation_id}:task`); }
  getFence(id: string) { return this.#read(`${id}:fence`, value => systemStylePreparationFenceSchema.parse(value), value => `${value.operation_id}:fence`); }
  async pinTask(raw: SystemStylePreparationTask) {
    const value = systemStylePreparationTaskSchema.parse(raw), key = `${value.operation_id}:task`;
    return withAgentRecordLease(this.root, namespace, value.operation_id, async () => {
      const original = await this.get(value.operation_id);
      if (!original || hash(original) !== value.control_digest || await this.getFence(value.operation_id)) throw Error("system_style_preparation_not_active");
      const previous = await this.getTask(value.operation_id);
      if (previous && !same(previous, value)) throw Error("system_style_original_task_conflict");
      if (!previous) await writeAgentRecord(this.root, namespace, key, value);
      return previous ?? value;
    });
  }
  async fence(raw: SystemStylePreparationFence) {
    const value = systemStylePreparationFenceSchema.parse(raw), key = `${value.operation_id}:fence`;
    return withAgentRecordLease(this.root, namespace, value.operation_id, async () => {
      const original = await this.get(value.operation_id);
      if (!original || hash(original) !== value.control_digest) throw Error("system_style_preparation_original_missing");
      const previous = await this.getFence(value.operation_id);
      if (!previous) await writeAgentRecord(this.root, namespace, key, value);
      return previous ?? value;
    });
  }
}
