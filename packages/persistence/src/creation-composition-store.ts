import { createHash } from "node:crypto";
import type { CreationArtifactRevisionRef } from "@onepix/domain";
import { compositionAdmissionSchema, compositionProbeReceiptSchema, compositionPublicationSchema, selectedCompositionArtifacts, type CreationCompositionAdmission, type CreationCompositionStore, type CompositionPublication, type CompositionProbeReceipt } from "@onepix/application";
import { canonicalAgentJson, readAgentRecord, withAgentRecordLease, writeAgentRecord } from "./agent-record-file.js";

const namespace = "creation-compositions-v1";
const digest = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const same = (a: unknown, b: unknown) => canonicalAgentJson(a) === canonicalAgentJson(b);
const key = (kind: string, id: string, source?: CreationArtifactRevisionRef) => JSON.stringify([kind, id, source ? [source.id, source.revision] : null]);
/** Protected immutable records; a publication receipt commits the exact ID/path binding. */
export class FileCreationCompositionStore implements CreationCompositionStore {
  readonly root: string;
  constructor(root: string) { this.root = root; }
  private read<T>(id: string, parse: (raw: unknown) => T) {
    return readAgentRecord(this.root, namespace, id, raw => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).sort().join() !== "digest,id,value") throw Error("composition_record_invalid");
      const record = raw as { id: string; digest: string; value: unknown };
      const value = parse(record.value);
      if (record.digest !== digest(value)) throw Error("composition_record_digest_mismatch");
      return { id: record.id, digest: record.digest, value };
    }, record => record.id).then(record => record?.value);
  }
  private async save<T>(id: string, value: T, parse: (raw: unknown) => T) {
    return withAgentRecordLease(this.root, namespace, id, async () => {
      const previous = await this.read(id, parse);
      if (previous) { if (!same(previous, value)) throw Error("composition_identity_conflict"); return previous; }
      await writeAgentRecord(this.root, namespace, id, { id, digest: digest(value), value }); return value;
    });
  }
  async get(id: string) { return this.read(key("admission", id), raw => this.validateAdmission(raw)); }
  private validateAdmission(raw: unknown) {
    const value = compositionAdmissionSchema.parse(raw);
    if (value.document_digest !== digest(value.document) || !same(value.document.brief.output, value.output) || !same(value.variant, value.request.variant) || !same(value.styles, value.request.styles)) throw Error("composition_admission_mismatch");
    const selected = selectedCompositionArtifacts(value.document);
    if (selected.length !== value.sources.length || selected.some((artifact, i) => {
      const pin = value.sources[i]!; return artifact.id !== pin.original.id || artifact.revision !== pin.original.revision || artifact.digest !== pin.original.digest || !same(artifact.content, pin.source);
    })) throw Error("composition_source_selection_mismatch");
    return value;
  }
  async admit(raw: CreationCompositionAdmission) { const value = this.validateAdmission(raw); return this.save(key("admission", value.id), value, raw => this.validateAdmission(raw)); }
  private async validatePublication(raw: unknown) {
    const value = compositionPublicationSchema.parse(raw);
    const admission = await this.get(value.admission_id); const pin = admission?.sources.find(pin => pin.original.id === value.source.id && pin.original.revision === value.source.revision);
    if (!admission || !pin || value.admission_digest !== digest(admission)) throw Error("composition_publication_mismatch");
    const { path, ...artifact } = pin.intended;
    if (!same(artifact, value.artifact) || value.record.path !== path || value.record.task_id !== artifact.task_id || value.record.kind !== artifact.kind || value.record.sha256 !== artifact.digest || value.record.size !== pin.record.size) throw Error("composition_publication_mismatch");
    return value;
  }
  async getPublication(id: string, source: CreationArtifactRevisionRef) {
    const value = await this.read(key("publication", id, source), raw => compositionPublicationSchema.parse(raw));
    if (!value) return undefined;
    if (value.admission_id !== id || (value.source.id !== source.id || value.source.revision !== source.revision)) throw Error("composition_publication_mismatch");
    return this.validatePublication(value);
  }
  async savePublication(raw: CompositionPublication) { const value = await this.validatePublication(raw); return this.save(key("publication", value.admission_id, value.source), value, raw => compositionPublicationSchema.parse(raw)); }
  private async validateProbe(raw: unknown) {
    const value = compositionProbeReceiptSchema.parse(raw); const publication = await this.getPublication(value.admission_id, value.source);
    if (!publication || publication.admission_digest !== value.admission_digest || digest(publication) !== value.publication_digest || digest(value.evidence) !== value.evidence_digest) throw Error("composition_probe_mismatch");
    return value;
  }
  async getProbe(id: string, source: CreationArtifactRevisionRef) {
    const value = await this.read(key("probe", id, source), raw => compositionProbeReceiptSchema.parse(raw));
    if (!value) return undefined;
    if (value.admission_id !== id || (value.source.id !== source.id || value.source.revision !== source.revision)) throw Error("composition_probe_mismatch");
    return this.validateProbe(value);
  }
  async saveProbe(raw: CompositionProbeReceipt) { const value = await this.validateProbe(raw); return this.save(key("probe", value.admission_id, value.source), value, raw => compositionProbeReceiptSchema.parse(raw)); }
}
