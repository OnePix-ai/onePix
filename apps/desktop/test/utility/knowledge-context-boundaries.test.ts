import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { unwrapResource } from "@onepix/application";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { importKnowledgeFile } from "../../src/utility/resources/task-selection.js";
import { readRelevantKnowledge } from "../../../../packages/node-engine/src/internal/utility/resources/relevant-knowledge.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true } as const;
const now = "2026-10-24T00:00:00Z";

test.each([
  ["English", "x ".repeat(4094) + "needle the desired product fact.", "needle"],
  ["Chinese", "x ".repeat(4094) + "x简短字幕保留产品名称。", "简短"],
  ["Unicode", "x ".repeat(4094) + "café supplies the desired fact.", "café"],
])("retains an indexed %s match across original UTF-8 source page boundaries", async (_language, text, query) => {
  const signal = AbortSignal.timeout(150_000);
  const root = await mkdtemp(join(tmpdir(), "onepix-knowledge-boundary-")); roots.push(root);
  const host = await createDesktopCreationResourceSources({ root, resourcesRoot: resolve("resources"), now: () => now, signal, deferredKnowledgeSignal: signal, policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) } });
  const descriptor = await importKnowledgeFile({ host, context: { ...access, actor: "user", operation_id: "resource_operation_boundary", timestamp: now }, source: { display_name: "boundary.md", base64: Buffer.from(text).toString("base64") }, signal, check: async () => {} });
  expect(unwrapResource(await host.knowledge.search(access, descriptor.ref, { query, limit: 8 })).items.length).toBeGreaterThan(0);
  const result = await readRelevantKnowledge({ host, access, ref: descriptor.ref, query, signal, check: async () => {} });
  const pages = result.pages.filter(page => page.source.kind === "knowledge_section");
  expect(pages.some(page => page.text.includes(query))).toBe(true);
  for (const page of pages) {
    const bytes = Buffer.from(page.text);
    expect(page.page_digest).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(Buffer.from(text).subarray(page.offset, page.offset + bytes.length).toString("utf8")).toBe(page.text);
    expect(page.ref).toEqual(descriptor.ref);
  }
}, 180_000);
