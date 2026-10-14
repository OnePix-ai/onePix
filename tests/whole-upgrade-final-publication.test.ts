import { expect, it } from "vitest";
import { artifactRefSchema } from "@onepix/domain";
import { matchesFinalPublication, type FinalPublicationObservation } from "./support/final-publication-observation.js";
import { remainingScenarioObservation } from "./support/scenario-observation.js";
const final = artifactRefSchema.parse({ schema_version: 1, id: `art_${"a".repeat(26)}`, task_id: `task_${"b".repeat(26)}`, digest: "c".repeat(64), kind: "video" });
const complete: FinalPublicationObservation = { task_session_id: "matching", document_revision: 3, runs: [{ task_id: final.task_id, status: "completed", selected: true, artifact_available: true }], artifacts: [final] };
it("requires matching final document artifact and selected completed run rather than backend completion alone", () => {
  const early = { ...complete, document_revision: 2, artifacts: [] };
  expect(matchesFinalPublication(early, "matching", final)).toBe(false);
  expect(matchesFinalPublication(complete, "matching", final)).toBe(true);
  expect(early.artifacts).toEqual([]);
});
it("refuses foreign sessions, tasks, changed digests and failed or missing selected artifacts", () => {
  expect(matchesFinalPublication(complete, "foreign", final)).toBe(false);
  for (const ref of [{ ...final, task_id: `task_${"d".repeat(26)}` }, { ...final, digest: "e".repeat(64) }]) expect(matchesFinalPublication({ ...complete, artifacts: [ref] }, "matching", final)).toBe(false);
  for (const run of [{ ...complete.runs[0]!, status: "failed" as const }, { ...complete.runs[0]!, selected: false }, { ...complete.runs[0]!, artifact_available: false }]) expect(matchesFinalPublication({ ...complete, runs: [run] }, "matching", final)).toBe(false);
  expect(matchesFinalPublication(undefined, "matching", final)).toBe(false);
});
it("shares one absolute90s postcondition allowance across probe, publication, playback and frames", () => {
  const started = 1000, budget = 90000;
  expect(remainingScenarioObservation(started, started + 2000, budget, 0)).toBe(88000);
  expect(remainingScenarioObservation(started, started + 45000, budget, 0)).toBe(45000);
  expect(remainingScenarioObservation(started, started + 89999, budget, 0)).toBe(1);
  expect(() => remainingScenarioObservation(started, started + budget, budget, 0)).toThrow("budget_exhausted");
  const selectedRemaining = remainingScenarioObservation(0, 1285000, 1290000, 0);
  expect(Math.min(budget, selectedRemaining)).toBe(5000);
});
