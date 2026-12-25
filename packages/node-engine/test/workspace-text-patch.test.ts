import { expect, it } from "vitest";
import { workspaceCommandSchema } from "@onepix/agent-contracts";
import { applyWorkspaceTextPatch } from "../src/internal/main/workspace-host.js";

const file = { schema_version: 1, root_id: "root_global", path: "shots.md", expected_sha256: "a".repeat(64) };

it("applies original UTF-16 ranges in order, retaining CRLF convention, BOM and untouched text", () => {
  const text = "\uFEFF木木\r\n🐈\r\n琪琪";
  expect(applyWorkspaceTextPatch(text, [
    { start: 1, end: 3, text: "木木\n乐乐" },
    { start: 5, end: 7, text: "🐿️\r\n🐈" },
    { start: 11, end: 11, text: "\n" },
  ])).toBe("\uFEFF木木\r\n乐乐\r\n🐿️\r\n🐈\r\n琪琪\r\n");
  expect(applyWorkspaceTextPatch("a\r\nb\nc", [{ start: 0, end: 1, text: "1\n2" }])).toBe("1\n2\r\nb\nc");
});

it.each([[1, 1], [0, 1], [3, 4], [2, 3], [4, 7], [4, 2], [0, NaN], [2.5, 4]])(
  "rejects invalid boundaries %i..%i rather than splitting CRLF or a Unicode scalar",
  (start, end) => {
    expect(() => applyWorkspaceTextPatch("🐈\r\n好", [{ start, end, text: "X" }])).toThrow("workspace_patch_conflict");
  },
);

it("rejects unpaired surrogates and overlapping ranges before mutation and checks the final UTF-8 budget", () => {
  const overlapping = [{ start: 0, end: 3, text: "a" }, { start: 2, end: 4, text: "b" }];
  expect(workspaceCommandSchema.safeParse({ ...file, operation: "write", text: "\ud800" }).success).toBe(false);
  expect(workspaceCommandSchema.safeParse({ ...file, operation: "patch", edits: overlapping }).success).toBe(false);
  expect(() => applyWorkspaceTextPatch("abcd", overlapping)).toThrow("workspace_patch_conflict");
  expect(() => applyWorkspaceTextPatch("a", [{ start: 0, end: 1, text: "\udc00" }])).toThrow("workspace_patch_conflict");
  expect(() => applyWorkspaceTextPatch("\r\n", [{ start: 0, end: 0, text: "\n".repeat(131072) }])).toThrow("workspace_byte_budget_exhausted");
});
