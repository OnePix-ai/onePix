import { createHash } from "node:crypto";
import { agentCitationSchema, agentKnowledgeQueryReportSchema, type AgentCitationV1, type AgentGoalRequestV1 } from "@onepix/agent-contracts";
import { canonicalCreationValue, unwrapResource, type ResourceAccessContext } from "@onepix/application";
import { sameResourceRevision, type ResourceCatalogCursor, type ResourceRevisionRef } from "@onepix/domain";
import { CreationResourceSourceReader, ResourceSelectionResolver, knowledgeResourceBodySchema } from "@onepix/library-management";
import type { createDesktopCreationResourceSources } from "./sources.js";
type SharedPlanningCitation = Extract<AgentCitationV1, {
  kind: "shared_resource";
}>;
const CATALOG_PAGE_SIZE = 16;
const MAX_CATALOG_PAGES = 16;
const MAX_DOCUMENTS = 128;
const MAX_CITATIONS = 16;
const MAX_CITATION_BYTES = 128 * 1024;
const QUERY_BYTES = 2048;

/** Queries the same exact Knowledge owners used by current pages; this publishes no index or resource. */
export async function loadPlanningKnowledge(input: {
  readonly host: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
  readonly access: ResourceAccessContext;
  readonly goal: string;
  /** Nonempty explicit choices exclude every other document except collection members. */
  readonly selected?: readonly ResourceRevisionRef[];
  readonly max_context_bytes?: number;
  readonly constraints: AgentGoalRequestV1["constraints"];
  readonly signal: AbortSignal;
  readonly check: () => Promise<void>;
}) {
  const {
    host,
    access,
    signal,
    check
  } = input;
  const encoder = new TextEncoder();
  const clip = (text: string, maximum: number) => {
    let retained = "";
    let retainedBytes = 0;
    for (const character of text) {
      const bytes = encoder.encode(character).byteLength;
      if (retainedBytes + bytes > maximum) break;
      retained += character;
      retainedBytes += bytes;
    }
    return retained;
  };
  const constraintText = canonicalCreationValue(input.constraints);
  const constraintQuery = clip(constraintText, 768);
  const goalQuery = clip(input.goal, QUERY_BYTES - encoder.encode(constraintQuery).byteLength - 1);
  const query = `${goalQuery}\n${constraintQuery}`;
  const queryTruncated = goalQuery !== input.goal || constraintQuery !== constraintText;
  const reader = new CreationResourceSourceReader({
    toolkit: host.toolkit,
    bytesDigest: host.bytesDigest
  });
  const requested = structuredClone(input.selected ?? []);
  const resolver = new ResourceSelectionResolver({ catalog: host.catalog, owners: host.repositories });
  const observed = requested.length ? undefined : unwrapResource(await resolver.observe(access, { kind: "default", resource_kind: "knowledge", purpose: "creation" }));
  const explicit: { ref: ResourceRevisionRef; collection: boolean }[] = [];
  for (const ref of requested) {
    if (ref.kind !== "knowledge") throw Error("planning_knowledge_source_changed");
    unwrapResource(await reader.select(access, { kind: "exact", ref }));
    const revision = unwrapResource(await host.knowledge.readRevision(access, ref));
    if (!revision || !sameResourceRevision(revision.metadata.ref, ref)) throw Error("planning_knowledge_source_changed");
    explicit.push({ ref, collection: revision.body.subtype === "collection" });
  }
  await check();
  const maximumBytes = input.max_context_bytes ?? MAX_CITATION_BYTES;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0 || maximumBytes > MAX_CITATION_BYTES) throw Error("context_limit");
  const ranked: {
    citation: SharedPlanningCitation;
    score: number;
    key: string;
  }[] = [];
  const selected: ResourceRevisionRef[] = [];
  let cursor: ResourceCatalogCursor | undefined;
  let pages = 0;
  let scanned = 0;
  let documents = 0;
  let unavailable = 0;
  let partialIndexes = 0;
  let total = 0;
  let remainingHits = 0;
  const direct = explicit.filter(choice => !choice.collection).filter((choice, index, all) => all.findIndex(other => sameResourceRevision(other.ref, choice.ref)) === index);
  const collections = explicit.some(choice => choice.collection);
  if (direct.length > 32) throw Error("context_limit");
  const queryDocument = async (ref: ResourceRevisionRef) => {
    signal.throwIfAborted();
    await check();
    const choice = unwrapResource(await reader.select(access, {
      kind: "exact",
      ref
    }));
    if (!choice || !sameResourceRevision(choice.ref, ref)) throw Error("planning_knowledge_source_changed");
    const revision = unwrapResource(await host.knowledge.readRevision(access, ref));
    if (!revision || !sameResourceRevision(revision.metadata.ref, ref)) throw Error("planning_knowledge_source_changed");
    const body = knowledgeResourceBodySchema.parse(revision.body);
    if (explicit.length && !explicit.some(choice => sameResourceRevision(choice.ref, ref) || choice.collection && body.subtype === "document" && sameResourceRevision(body.collection, choice.ref))) {
      unavailable += 1;
      return;
    }
    if (body.subtype !== "document") {
      unavailable += 1;
      return;
    }
    const stages = revision.metadata.applicability.stages;
    if (stages.length && !stages.includes("brief")) {
      unavailable += 1;
      return;
    }
    documents += 1;
    const result = unwrapResource(await host.knowledge.search(access, ref, {
      query,
      limit: 8
    }));
    await check();
    if (!sameResourceRevision(result.ref, ref)) throw Error("planning_knowledge_source_changed");
    selected.push(ref);
    if (!result.indexed) {
      partialIndexes += 1;
      return;
    }
    if (result.next_cursor) remainingHits += result.total_count - result.offset - result.items.length;
    for (const hit of result.items) {
      if (!sameResourceRevision(hit.citation.resource_ref, ref) || hit.citation.source_digest !== body.source.snapshot.digest || !body.sections.some(section => section.id === hit.citation.section_id) || createHash("sha256").update(hit.text).digest("hex") !== hit.citation.chunk_digest) {
        throw Error("planning_knowledge_source_changed");
      }
      const citation = agentCitationSchema.parse({
        kind: "shared_resource",
        schema_version: 1,
        display_label: revision.metadata.name,
        scope: ref.scope.kind === "global" ? {
          kind: "user",
          id: "global"
        } : {
          kind: "project",
          id: ref.scope.project_id
        },
        supplied_text: hit.text,
        metadata: {
          source_digest: body.source.snapshot.digest,
          origin: body.source.origin,
          usage: body.source.usage,
          interpretation: body.interpretation,
          evidence: body.evidence,
          captured_at: body.source.captured_at,
          attribution: body.source.attribution
        },
        proof: {
          kind: "indexed_excerpt",
          resource_ref: ref,
          section_id: hit.citation.section_id,
          chunk_id: hit.citation.chunk_id,
          chunk_digest: hit.citation.chunk_digest,
          source_digest: hit.citation.source_digest
        }
      });
      if (!("kind" in citation)) throw Error("planning_knowledge_source_changed");
      if (ranked.some(item => item.citation.supplied_text === citation.supplied_text)) continue;
      ranked.push({
        citation,
        score: hit.score,
        key: canonicalCreationValue(citation)
      });
    }
    ranked.sort((left, right) => right.score - left.score || left.key.localeCompare(right.key, "en"));
    if (ranked.length > MAX_CITATIONS) {
      remainingHits += ranked.length - MAX_CITATIONS;
      ranked.length = MAX_CITATIONS;
    }
  };
  // An exact document is already an authorized choice, independent of its
  // position in discovery. Catalog progress describes only actual list calls.
  for (const choice of direct) await queryDocument(choice.ref);
  if (!observed?.automatic_context_suppressed && (!explicit.length || collections)) do {
    signal.throwIfAborted();
    await check();
    const page = unwrapResource(await reader.discover(access, {
      scope: access.task_scope, kinds: ["knowledge"], query: "", lifecycle: "live", defaults_only: false,
      limit: CATALOG_PAGE_SIZE, ...(cursor ? { cursor } : {})
    }));
    await check();
    if (page.offset !== (cursor?.offset ?? 0) || page.next_cursor && page.next_cursor.offset <= page.offset) throw Error("planning_knowledge_source_changed");
    pages += 1;
    total = page.total_count;
    for (const descriptor of page.items) {
      signal.throwIfAborted();
      scanned += 1;
      const ref = descriptor.status.effective_ref;
      if (!ref || direct.some(choice => sameResourceRevision(choice.ref, ref))) {
        unavailable += 1;
        continue;
      }
      await queryDocument(ref);
      if (documents >= MAX_DOCUMENTS) break;
    }
    const processed = scanned - page.offset;
    cursor = processed < page.items.length ? {
      schema_version: 1, scope: page.scope, query_digest: page.query_digest,
      system_inventory_digest: page.system_inventory_digest, catalog_revision: page.catalog_revision,
      offset: scanned
    } : page.next_cursor;
    if (documents >= MAX_DOCUMENTS) break;
    // Explicit collection membership must not depend on unrelated resources
    // preceding it. Automatic discovery still has its original page budget.
  } while (cursor && (collections || pages < MAX_CATALOG_PAGES));
  for (const ref of selected) {
    const current = unwrapResource(await reader.select(access, {
      kind: "exact",
      ref
    }));
    if (!current || !sameResourceRevision(current.ref, ref)) throw Error("planning_knowledge_source_changed");
  }
  if (observed) unwrapResource(await resolver.recheck(access, observed));
  for (const choice of explicit) unwrapResource(await reader.select(access, { kind: "exact", ref: choice.ref }));
  await check();
  const citations: SharedPlanningCitation[] = [];
  let retainedBytes = 0;
  for (const item of ranked) {
    const bytes = encoder.encode(item.key).byteLength;
    if (retainedBytes + bytes > maximumBytes) {
      remainingHits += 1;
      continue;
    }
    retainedBytes += bytes;
    citations.push(item.citation);
  }
  const report = agentKnowledgeQueryReportSchema.parse({
    schema_version: 1,
    query_digest: createHash("sha256").update(query).digest("hex"),
    query_truncated: queryTruncated,
    ...(direct.length ? { direct_documents: direct.length } : {}),
    catalog: {
      pages,
      scanned,
      total,
      complete: !cursor && scanned === total,
      ...(cursor ? {
        next_cursor: cursor
      } : {})
    },
    documents: {
      eligible: documents,
      queried: documents,
      indexed: documents - partialIndexes,
      searched: documents - partialIndexes,
      ineligible: unavailable,
      unindexed: partialIndexes
    },
    supplied_count: citations.length,
    remaining_hits: remainingHits,
    remaining_hits_lower_bound: Boolean(cursor) || partialIndexes > 0
  });
  return {
    citations,
    report,
    retrieval_mode: "keyword_only" as const,
    recheck: async () => {
      signal.throwIfAborted();
      if (observed) unwrapResource(await resolver.recheck(access, observed));
      for (const choice of explicit) unwrapResource(await reader.select(access, { kind: "exact", ref: choice.ref }));
      for (const ref of selected) {
        const current = unwrapResource(await reader.select(access, {
          kind: "exact",
          ref
        }));
        if (!current || !sameResourceRevision(current.ref, ref)) throw Error("planning_knowledge_source_changed");
      }
      await check();
    }
  };
}
