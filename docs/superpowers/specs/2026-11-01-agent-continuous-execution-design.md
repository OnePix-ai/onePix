# Agent continuous execution

The user requested compatible model output and continuous execution across the Agent workflow after repeated document validation, unavailable artifacts, and premature recovery exhaustion. This implements the direction already discussed in the conversation; it does not introduce a second runtime, a new page layout, mandatory reviews, or new provider permissions.

## Evidence

The snowball task at journal revision 492 has a rejected document action (`creation_artifact_unavailable`), a successful tool-schema read, and a received invalid document proposal. The host appends an explicit corrective retry, then pauses before dispatching that correction because earlier model requests consumed the work-recovery counter. The rejected proposal is reported only as two `custom` issues at `document`. Context estimates are 72–82k tokens.

## Design

- Keep JSON task state, original action identities, immutable receipts and deterministic media execution authoritative. Representation tolerance never creates permissions, refs, media, successful outcomes or new spending authority.
- Treat a bounded format correction as part of its original logical attempt. A queued correction may finish only for its exact unchanged user/context/lane; it cannot bypass denied permissions, real call/time/cost limits, unknown outcomes or the repeated-success guard. Reads and restarts do not replenish retries.
- Let the model submit a typed document-section change. The host retains omitted sections, derives the next revision and preserves work identity, then applies the same complete document validation and original execution admission as before. Full canonical documents remain the persisted format; there is one execution runtime.
- Emit finite constraint codes and schema-owned field paths for rejected proposals. Resolve local schema references without reflecting arbitrary rejected dictionary keys or prose. Artifact availability rejection remains authoritative and should guide use of verified host-issued sources.
- Accept only unambiguous provider JSON presentation differences, such as a sole complete JSON code fence. Preserve duplicate-key, bounds, prototype-key, refusal and incomplete-output checks. Unknown or potentially applied provider/tool operations require original receipt reconciliation.
- Remove exact duplicate successful tool-schema observations only from the model projection; retain newest full contract, distinct contracts, all outcomes and complete journal history. Measure the actual projected prompt.
- Bridge adopted plain PNG/JPEG/WebP images up to 16 MiB from original task-owned ResourceRefs to deterministic image ArtifactRefs. Keep original receipt targets unchanged. Draft validation, image analysis, source copying, composition and historical verification resolve the original journal action, immutable receipt, exact scope/work and verified retained bytes. Unsupported or larger images retain their streaming adoption contract without claiming a derived image ref.
- A committed adoption with no completed local derivation has no live background worker. Read-only lookup returns no settled result, then the existing runner may resume only the exact original task-local derivation after normal fresh admission. It cannot re-adopt, read source paths, bypass cancellation/time/unknown fences, or repair already committed corrupt bytes during a read. Record proven malformed image failures against original receipt/manifest and return an explicit failed outcome; allow bounded alternative-source reasoning, while runtime/I/O failures never permanently poison valid sources.
- Preserve workflow choices, current page layout, source files and generated media. Use focused local unit/direct regressions, with relevant type/build checks if cross-module integration warrants them. No paid provider calls or full release/E2E gates by default.

## Alternatives

Increasing the retry setting alone preserves misleading accounting and poor error feedback. Relaxing validation or guessing references risks invalid work. The chosen approach separates representation, semantic validation and execution recovery while retaining the existing grants and budgets.
