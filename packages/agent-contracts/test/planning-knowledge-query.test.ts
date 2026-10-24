import { expect, test } from "vitest";
import * as contracts from "../src/index.js";

test("planning Knowledge coverage has a bounded versioned contract without widening source issues", () => {
  const schema = contracts.agentKnowledgeQueryReportSchema;
  expect(schema).toBeDefined();
  const report = {
    schema_version: 1, query_digest: "a".repeat(64), query_truncated: false,
    catalog: { pages: 2, scanned: 17, total: 17, complete: true },
    documents: { queried: 1, eligible: 1, indexed: 1, searched: 1, ineligible: 16, unindexed: 0 },
    supplied_count: 1, remaining_hits: 0, remaining_hits_lower_bound: false,
  };
  expect(schema.parse(report)).toEqual(report);
  expect(schema.safeParse({ ...report, documents: { ...report.documents, indexed: 2 } }).success).toBe(false);
  const incomplete = { ...report, catalog: { ...report.catalog, total: 18, complete: false, next_cursor: { schema_version: 1, scope: { kind: "global" }, query_digest: "b".repeat(64), system_inventory_digest: "c".repeat(64), catalog_revision: 1, offset: 17 } }, remaining_hits_lower_bound: true };
  expect(schema.safeParse(incomplete).success).toBe(true);
  expect(schema.safeParse({ ...incomplete, remaining_hits_lower_bound: false }).success).toBe(false);
  expect(schema.safeParse({ ...report, supplied_count: 17 }).success).toBe(false);
  expect(schema.safeParse({ ...report, catalog: { ...report.catalog, scanned: 16 } }).success).toBe(false);
  expect(schema.safeParse({ ...report, documents: { ...report.documents, queried: 129 } }).success).toBe(false);
});

test("reports direct document queries separately from the discovery cursor", () => {
  const report = { schema_version: 1, query_digest: "a".repeat(64), query_truncated: false,
    direct_documents: 1, catalog: { pages: 0, scanned: 0, total: 0, complete: true },
    documents: { queried: 1, eligible: 1, indexed: 1, searched: 1, ineligible: 0, unindexed: 0 },
    supplied_count: 1, remaining_hits: 0, remaining_hits_lower_bound: false };
  expect(contracts.agentKnowledgeQueryReportSchema.parse(report)).toEqual(report);
  expect(contracts.agentKnowledgeQueryReportSchema.safeParse({ ...report, direct_documents: 0 }).success).toBe(false);
  expect(contracts.agentKnowledgeQueryReportSchema.safeParse({ ...report, direct_documents: 33 }).success).toBe(false);
});
