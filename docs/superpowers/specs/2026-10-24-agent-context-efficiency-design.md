# Agent context and reasoning efficiency

User approved the four-part proposal in this conversation on 2026-10-24 and requested continuous implementation. This document records the accepted direction and implementation decisions.

## Goals and constraints

- Preserve onePix navigation, page layout, one-click/direct creation, approve-once plan review and interactive stage review. No new mandatory confirmation.
- Keep deterministic pipeline admission, scope, approvals, budgets, artifact verification and original media authoritative. JSON journals remain durable history. Never derive authority or success from summaries.
- Budget the complete outgoing prompt (instructions, output schema, tool contracts, state, resource pages, conversation and evidence). Honor configured model context windows, output reservation and safety margin, with the existing byte guard retained. Measurements are explicitly estimates until a provider reports usage.
- At 70% prepare incremental compaction; at 80% compact before another request; target 40–50% where fixed state permits. Prefer the last 6–8 user turns intact, retain current state and unresolved operations. Full history remains readable.
- Persist versioned, source-bound checkpoints. Model summaries are fallible historical evidence. Keep latest user instructions verbatim. A failed, stale or unknown compaction must not grant permissions, erase history or replay uncertain paid requests.
- Progressive tools expose metadata first and exact schemas on demand. Runtime admission always validates the original full registered schema. Restrict broad pipeline schemas to the requested kinds without removing valid product workflows.
- Resource directory -> scoped relevant pages -> full source through existing read tools. Honor explicit refs/exclusions/null, exact revisions and scope. Deduplicate overlapping content and enforce aggregate budgets. Improve Chinese lexical matching. Hybrid retrieval accepts a real EmbeddingPort; absent an explicitly configured semantic backend, production remains keyword-only and must not call a new external service or label hashed terms as semantic search.
- Reasoning intent auto/fast/deep defaults to auto; complex planning high, lightweight conversation low. Map only declared model/protocol capabilities, preserve provider default for unknown capabilities, report effective fallback. Verify/cache the exact protocol + JSON + reasoning combination. Keep existing first-selection diagnosis and retry.

## Approach

Extend the current contracts, native resource host, model bridge and CreationRunner. Keep all raw events and media. Host checkpoints and model summaries complement current task documents; they do not replace them. Add small controls inside existing model settings and provider advanced surfaces.

Rejected alternatives: blindly enabling max reasoning on all requests; full-history injection; lossy truncation without provenance; switching runtime architectures; automatically uploading local knowledge to an unconfigured embedding service.

## Verification

Test request budgets and thresholds, >64-message continuation, source-bound restart recovery, stale/cancelled/unknown summary handling, no repeated provider submissions, scoped tool discovery, exact-schema dispatch, keyword relevance including Chinese, resource scope/revocation/exclusions, reasoning protocol mappings and cache separation. Run affected suites, typecheck and desktop build after final changes. No packaging, installation or release evidence gates are requested.


## Implemented defaults

- `auto` preserves the provider default when capabilities are unknown. For declared effort APIs, complex requests prefer `high`, lightweight requests prefer `low`; `fast` prefers `low`, while `deep` can use the highest explicitly declared effort. Boolean thinking and budget APIs use their declared controls. No model-name allowlist is used.
- A declared context window controls both actual requests and verification probes. The fallback is 524,288 tokens. Output allowance is at most 32,768 tokens and one quarter of the window. The safety margin is at most 8,192 tokens and one eighth of the window. With both full reserves, the fallback leaves 483,328 estimated input tokens and a declared 1,000,000-token window leaves 959,040. The complete prompt is limited to 2 MiB of UTF-8 at two bytes per estimated token. Provider token counts can differ.
- 70% utilization limits optional evidence/history growth; at 80% the runner attempts compaction before the next request. Fixed current documents, required resources and the latest eight original user messages remain intact, so a 40–50% target is conditional on their size. If required state still cannot fit, the task pauses instead of silently discarding requirements.
- Summary batches are measured against the same pinned window before reservation and shrink only at complete source-event boundaries; subsequent checkpoints cover the remaining history incrementally.
- Checkpoints retain source coverage, summary and exact host-selected prohibition/requirement quotations. Historical context cannot approve actions or supply original user-message evidence for memory/resource mutations. Raw original history remains in the journal and is available through scoped paged reads.
- A structured HTTP 400/413 context-window refusal permits one forced compaction/retry. Free-text error messages, network uncertainty and unknown paid results do not trigger this retry. Compaction itself consumes the original model/time allowances.
- Production resource loading is `keyword_only` with Chinese relevance and progressive source pages. The optional hybrid retriever accepts an explicitly supplied real embedding backend; this change does not configure an embedding service or upload local knowledge to a new destination.

## UI consistency

The existing model field order, navigation, one-click flow and review policies remain in place. Thinking intent is an additional ordinary model-settings field at the end of the existing list. Advanced model declarations stay collapsed inside the provider editor and reuse its existing full-width form, fieldset, checkbox and responsive grid classes. The effective-setting explanation and automatic diagnosis/retry stay within the current settings surfaces.
