import { expect, it } from "vitest";
import * as domain from "../src/index.js";

const ref = { kind: "memory", id: "memory.source", scope: { kind: "global" }, revision: 3, digest: "a".repeat(64) } as const;
const source = { kind: "body" } as const;
const whole = { schema_version: 1, ref, source, text: "正文🙂", offset: 0, total_bytes: 10, format: "json", page_digest: "b".repeat(64), completeness: "whole" } as const;
function withoutText(page: domain.CreationResourceSourcePage) {
  const { text: _text, ...proof } = page;
  return proof;
}
const attachment = (owner: domain.ResourceIdentity, byteLength: number) => ({
  schema_version: 1 as const, id: `resource_file_${"c".repeat(64)}`, owner, digest: "d".repeat(64), manifest_digest: "c".repeat(64), media_type: "text/plain", byte_length: byteLength,
});

it("exports a strict shared proof that projects page fields without retaining text", () => {
  expect(domain.creationResourceSourceProofSchema).toBeDefined();
  const page = domain.creationResourceSourcePageSchema.parse(whole);
  const proof: domain.CreationResourceSourceProof = domain.creationResourceSourceProofSchema.parse(withoutText(page));
  expect(proof).toEqual(withoutText(page));
  expect(proof).not.toHaveProperty("text");
  expect(domain.creationResourceSourceProofSchema.safeParse(page).success).toBe(false);
  for (const extra of [{ adopted: true }, { approved: true }, { complete_read: true }, { text: "" }]) {
    expect(domain.creationResourceSourceProofSchema.safeParse({ ...proof, ...extra }).success).toBe(false);
  }
});

it("accepts whole, partial, final, empty and maximum-bound pages with identical proof projections", () => {
  const pages = [whole,
    { ...whole, text: "正文", total_bytes: 10, next_offset: 6, completeness: "partial" },
    { ...whole, text: "🙂", offset: 6, total_bytes: 10, completeness: "partial" },
    { ...whole, text: "", total_bytes: 0 },
    { ...whole, text: "", offset: 10, total_bytes: 10, completeness: "partial" },
    { ...whole, text: "x".repeat(65_536), total_bytes: 65_536 },
    { ...whole, text: "x", offset: Number.MAX_SAFE_INTEGER - 1, total_bytes: Number.MAX_SAFE_INTEGER, completeness: "partial" },
  ];
  for (const raw of pages) {
    const page = domain.creationResourceSourcePageSchema.parse(raw);
    expect(domain.creationResourceSourceProofSchema.parse(withoutText(page))).toEqual(withoutText(page));
  }
});

it("rejects impossible proof byte ranges and completeness independently of text", () => {
  const proof = withoutText(domain.creationResourceSourcePageSchema.parse(whole));
  const malformed = [
    { offset: -1 }, { offset: 0.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 }, { offset: 11 },
    { total_bytes: -1 }, { total_bytes: Number.MAX_SAFE_INTEGER + 1 },
    { next_offset: 0, completeness: "partial" }, { next_offset: 10, completeness: "partial" },
    { next_offset: 11, completeness: "partial" }, { offset: 6, next_offset: 5, completeness: "partial" },
    { offset: 6, next_offset: 6, completeness: "partial" },
    { total_bytes: 65_537 }, { next_offset: 65_537, total_bytes: 65_538, completeness: "partial" },
    { completeness: "partial" }, { offset: 6, completeness: "whole" }, { next_offset: 6, completeness: "whole" },
  ];
  for (const change of malformed) expect(domain.creationResourceSourceProofSchema.safeParse({ ...proof, ...change }).success, JSON.stringify(change)).toBe(false);
});

it("shares exact kind, format and attachment ownership checks between proof and page", () => {
  const projectScope = { kind: "project", project_id: `project_${"p".repeat(26)}` } as const;
  for (const selection of [
    { ref: { ...ref, kind: "knowledge" as const, scope: projectScope }, source: { kind: "knowledge_section", section_id: "full" } as const },
    { ref: { ...ref, kind: "skill" as const, scope: projectScope }, source: { kind: "skill_file", path: "references/full.md" } as const },
  ]) {
    const { kind, id, scope } = selection.ref;
    const owner = { kind, id, scope };
    const page = domain.creationResourceSourcePageSchema.parse({ ...whole, ...selection, format: "text", attachment_ref: attachment(owner, 10) });
    const proof = withoutText(page);
    expect(domain.creationResourceSourceProofSchema.parse(proof)).toEqual(proof);
    const bad = [
      { format: "json" }, { ref: { ...selection.ref, kind: "memory" } },
      { attachment_ref: attachment({ ...owner, scope: { kind: "global" } }, 10) },
      { attachment_ref: attachment({ ...owner, scope: { kind: "project", project_id: `project_${"q".repeat(26)}` } }, 10) },
      { attachment_ref: attachment({ ...owner, id: "other" }, 10) },
      { attachment_ref: attachment(owner, 9) },
    ];
    for (const change of bad) {
      expect(domain.creationResourceSourceProofSchema.safeParse({ ...proof, ...change }).success).toBe(false);
      expect(domain.creationResourceSourcePageSchema.safeParse({ ...page, ...change }).success).toBe(false);
    }
  }
  const proof = withoutText(domain.creationResourceSourcePageSchema.parse(whole));
  for (const change of [
    { format: "text" }, { source: { kind: "knowledge_section", section_id: "full" } },
    { source: { kind: "skill_file", path: "SKILL.md" } }, { source: { kind: "unknown" } },
    { attachment_ref: attachment({ kind: ref.kind, id: ref.id, scope: ref.scope }, 10) },
  ]) {
    expect(domain.creationResourceSourceProofSchema.safeParse({ ...proof, ...change }).success).toBe(false);
    expect(domain.creationResourceSourcePageSchema.safeParse({ ...whole, ...change }).success).toBe(false);
  }
});

it("keeps page UTF-8 byte checks stricter than text-free structural proof", () => {
  const proof = withoutText(domain.creationResourceSourcePageSchema.parse(whole));
  expect(domain.creationResourceSourceProofSchema.safeParse(proof).success).toBe(true);
  const bad = [
    { text: "正文" }, { text: "🙂", offset: 8, completeness: "partial" },
    { text: "正文", next_offset: 5, completeness: "partial" },
    { text: "", next_offset: 0, completeness: "partial" },
    { text: "🙂".repeat(16_385), total_bytes: 65_540 },
    { text: "x", offset: Number.MAX_SAFE_INTEGER, total_bytes: Number.MAX_SAFE_INTEGER, completeness: "partial" },
    { text: "正文", total_bytes: 10, completeness: "partial" },
  ];
  for (const change of bad) expect(domain.creationResourceSourcePageSchema.safeParse({ ...whole, ...change }).success, JSON.stringify(change).slice(0, 100)).toBe(false);
});

it("validates digest syntax without claiming content verification or full source authorization", () => {
  const proof = withoutText(domain.creationResourceSourcePageSchema.parse(whole));
  // No text is present; a well-formed digest is an exact claim for the host to verify.
  expect(domain.creationResourceSourceProofSchema.parse({ ...proof, page_digest: "f".repeat(64) }).page_digest).toBe("f".repeat(64));
  for (const bad of ["", "sha256:bad", "A".repeat(64), "a".repeat(63)]) {
    expect(domain.creationResourceSourceProofSchema.safeParse({ ...proof, page_digest: bad }).success).toBe(false);
  }
});
