import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync, statSync, symlinkSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { createBoundedPlanningResearchDiagnosticWriter } from "../../../../packages/node-engine/src/internal/utility/agent/planning-research-diagnostic.js";

it("bounds the diagnostic file and leaves a full existing file unchanged", () => {
 const root = mkdtempSync(join(tmpdir(), "onepix-research-diagnostic-")), path = join(root, "failures.jsonl");
 try {
  const write = createBoundedPlanningResearchDiagnosticWriter(path), event = { schema_version: 1 as const, agent_session_id: `agt_${"a".repeat(32)}`, kind: "unexpected" as const, error_type: "Error" };
  write(event);
  expect(existsSync(path) ? readFileSync(path, "utf8") : "").toBe(`${JSON.stringify(event)}\n`);
  for (let count = 0; count < 2000; count++) write(event);
  expect(readFileSync(path).byteLength).toBeLessThanOrEqual(65536);
  const full = Buffer.alloc(65536, 32); writeFileSync(path, full); write(event);
  expect(readFileSync(path)).toEqual(full);
  expect(() => createBoundedPlanningResearchDiagnosticWriter(join(root, "missing", "failures.jsonl"))(event)).not.toThrow();
 } finally { rmSync(root, { recursive: true, force: true }); }
});

it("keeps development validation records private, bounded and outside symbolic links", () => {
 const root = mkdtempSync(join(tmpdir(), "onepix-validation-diagnostic-")), path = join(root, "failures.jsonl"), target = join(root, "untouched.jsonl");
 try {
  const write = createBoundedPlanningResearchDiagnosticWriter(path), event = { schema_version: 1 as const, agent_session_id: `agt_${"a".repeat(32)}`, kind: "guard" as const, guard: "candidate_constraints_mismatch", attempt: 1, boundary: "validation" };
  write(event);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8")).toBe(`${JSON.stringify(event)}\n`);
  const before = readFileSync(path);
  write({ ...event, guard: "x".repeat(4096) });
  expect(readFileSync(path)).toEqual(before);
  chmodSync(path, 0o644); write(event);
  expect(readFileSync(path)).toEqual(before);
  writeFileSync(target, "untouched");
  rmSync(path); symlinkSync(target, path); write(event);
  expect(readFileSync(target, "utf8")).toBe("untouched");
 } finally { rmSync(root, { recursive: true, force: true }); }
});
