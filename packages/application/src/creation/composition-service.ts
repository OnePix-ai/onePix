import { canonicalCreationValue } from "./contracts.js";
import { compositionAdmissionSchema, compositionProbeReceiptSchema, compositionPublicationSchema, compositionRequestSchema, type CreationCompositionAuthority, type CreationCompositionSourcePort, type CreationCompositionStore } from "./composition-contracts.js";

/** Immutable child admission and finite source reconciliation; never changes the current work. */
export class CreationCompositionService<E> {
  readonly store: CreationCompositionStore;
  readonly authority: CreationCompositionAuthority;
  readonly sources: CreationCompositionSourcePort<E>;
  readonly digest: (value: unknown) => string;
  constructor(options: { store: CreationCompositionStore; authority: CreationCompositionAuthority; sources: CreationCompositionSourcePort<E>; digest: (value: unknown) => string }) {
    this.store = options.store; this.authority = options.authority; this.sources = options.sources; this.digest = options.digest;
  }
  async admit(raw: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const request = compositionRequestSchema.parse(raw);
    const existing = await this.store.get(request.id);
    if (existing) {
      if (canonicalCreationValue(existing.request) !== canonicalCreationValue(request)) throw Error("composition_identity_conflict");
      await this.authority.verify(existing, signal); return existing;
    }
    const admission = compositionAdmissionSchema.parse(await this.authority.prepare(request, signal));
    if (canonicalCreationValue(admission.request) !== canonicalCreationValue(request)) throw Error("composition_identity_conflict");
    signal.throwIfAborted(); return this.store.admit(admission);
  }
  async materialize(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const admission = await this.store.get(id); if (!admission) throw Error("composition_admission_missing");
    await this.authority.verify(admission, signal);
    const admissionDigest = this.digest(admission);
    const results = [];
    for (const pin of admission.sources) {
      signal.throwIfAborted();
      let publication = await this.store.getPublication(id, pin.original);
      if (!publication) {
        publication = compositionPublicationSchema.parse(await this.sources.materialize(admission, pin, signal));
        if (publication.admission_digest !== admissionDigest) throw Error("composition_publication_mismatch");
        publication = await this.store.savePublication(publication);
      }
      await this.sources.restore(admission, publication, signal);
      let receipt = await this.store.getProbe(id, pin.original);
      if (!receipt) {
        const evidence = this.sources.parseEvidence(await this.sources.probe(admission, publication, signal));
        receipt = compositionProbeReceiptSchema.parse({ schema_version: 1, admission_id: id, admission_digest: admissionDigest, source: { id: pin.original.id, revision: pin.original.revision }, publication_digest: this.digest(publication), evidence, evidence_digest: this.digest(evidence) });
        signal.throwIfAborted(); receipt = await this.store.saveProbe(receipt);
      }
      if (receipt.admission_digest !== admissionDigest || receipt.publication_digest !== this.digest(publication) || receipt.evidence_digest !== this.digest(receipt.evidence)) throw Error("composition_probe_mismatch");
      results.push({ original: pin.original, artifact: publication.artifact, evidence: this.sources.parseEvidence(receipt.evidence), publication, receipt });
    }
    return { admission, sources: results };
  }
}
