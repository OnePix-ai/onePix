import { canonicalCreationValue, unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { sameResourceRevision, type ResourceCatalogCursor, type ResourceRevisionRef } from "@onepix/domain";
import { CreationResourceSourceReader, knowledgeResourceBodySchema } from "@onepix/library-management";
import { tokenizeRetrievalText } from "@onepix/retrieval";
import type { CreationAppliedResourceV1 } from "@onepix/agent-contracts";
import type { createDesktopCreationResourceSources } from "./sources.js";

/** Search derived excerpts first; only matching original byte pages enter the prompt. */
export async function readRelevantKnowledge(input: {
  readonly host: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  readonly access: ResourceAccessContext;
  readonly ref: ResourceRevisionRef;
  readonly query: string;
  readonly stage?: import("@onepix/domain").CreationStage;
  readonly signal: AbortSignal;
  readonly check: () => Promise<void>;
}) {
  const { host, access, ref, signal, check } = input;
  const reader = new CreationResourceSourceReader({ toolkit: host.toolkit, bytesDigest: host.bytesDigest });
  const normalizedQuery = input.query.normalize("NFKC").toLocaleLowerCase("und");
  const terms = new Set(tokenizeRetrievalText(normalizedQuery));
  const refs: ResourceRevisionRef[] = [];
  const root = unwrapResource(await host.knowledge.readRevision(access, ref));
  if (!root || !sameResourceRevision(root.metadata.ref, ref)) throw Error("creation_resource_context_changed");
  const documents = [];
  if (root.body.subtype === "document") documents.push(root);
  else {
    let cursor: ResourceCatalogCursor | undefined;
    let pages = 0;
    do {
      signal.throwIfAborted();
      if (++pages > 16) throw Error("context_limit");
      const page = unwrapResource(await reader.discover(access, { scope: access.task_scope, kinds: ["knowledge"], query: "", lifecycle: "live", defaults_only: false, limit: 64, ...(cursor ? { cursor } : {}) }));
      for (const item of page.items) {
        const effective = item.status.effective_ref;
        if (!effective) continue;
        const source = unwrapResource(await host.knowledge.readRevision(access, effective));
        if (source?.body.subtype === "document" && sameResourceRevision(source.body.collection, ref)) documents.push(source);
      }
      cursor = page.next_cursor;
    } while (cursor);
  }
  const ranked: { page: CreationAppliedResourceV1; score: number; key: string }[] = [];
  const metadata = [unwrapResource(await reader.read(access, { ref, source: { kind: "body" }, offset: 0, limit: 8192 }))];
  for (const source of documents) {
    signal.throwIfAborted();
    const documentRef = source.metadata.ref;
    const body = knowledgeResourceBodySchema.parse(source.body);
    if (body.subtype !== "document") continue;
    if (source.metadata.applicability.stages.length && (!input.stage || !source.metadata.applicability.stages.includes(input.stage))) continue;
    unwrapResource(await reader.select(access, { kind: "exact", ref: documentRef }));
    refs.push(documentRef);
    const result = unwrapResource(await host.knowledge.search(access, documentRef, { query: input.query, limit: 8 }));
    await check();
    if (!sameResourceRevision(result.ref, documentRef)) throw Error("creation_resource_context_changed");
    if (!result.items.length) continue;
    const sections = [...new Set(result.items.map(hit => {
      if (!sameResourceRevision(hit.citation.resource_ref, documentRef) || hit.citation.source_digest !== body.source.snapshot.digest || !body.sections.some(section => section.id === hit.citation.section_id)) throw Error("creation_resource_context_changed");
      return hit.citation.section_id;
    }))];
    if (!sameResourceRevision(documentRef, ref)) metadata.push(unwrapResource(await reader.read(access, { ref: documentRef, source: { kind: "body" }, offset: 0, limit: 8192 })));
    for (const sectionId of sections) {
      let offset = 0;
      for (;;) {
        signal.throwIfAborted();
        const page = unwrapResource(await reader.read(access, { ref: documentRef, source: { kind: "knowledge_section", section_id: sectionId }, offset, limit: 8192 }));
        const normalized = page.text.normalize("NFKC").toLocaleLowerCase("und");
        const matches = new Set(tokenizeRetrievalText(normalized).filter(term => terms.has(term)));
        const score = matches.size + (normalized.includes(normalizedQuery) ? 1 : 0);
        if (score) ranked.push({ page, score, key: canonicalCreationValue([documentRef, sectionId, offset]) });
        if (page.next_offset === undefined) break;
        offset = page.next_offset;
      }
    }
  }
  ranked.sort((left, right) => right.score - left.score || left.key.localeCompare(right.key, "en"));
  const selected = ranked.slice(0, 4).map(item => item.page);
  // A collection member's metadata is useful only when its source text was supplied.
  const pages = [...metadata.filter(page => sameResourceRevision(page.ref, ref) || selected.some(value => sameResourceRevision(value.ref, page.ref))), ...selected];
  return { pages, refs };
}
