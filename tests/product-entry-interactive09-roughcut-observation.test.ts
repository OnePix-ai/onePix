import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { beforeEach, expect, it } from "vitest";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";

const bytes = readFileSync(resolve("tests/fixtures/product-entry/interactive09-roughcut-observation.json"));
const original = JSON.parse(bytes.toString());
const early = original.early_response.response.value as TaskSessionDetailViewV1;
const late = original.late_event.event.detail as TaskSessionDetailViewV1;
const { readJsonl } = createRequire(import.meta.url)(resolve("tests/e2e/fixtures/product-entry-jsonl.cjs")) as { readJsonl(path: string): string };
const { roughCutReviewSnapshot } = createRequire(import.meta.url)("./e2e/fixtures/product-entry-observation-scope.cjs") as {
  roughCutReviewSnapshot(detail: TaskSessionDetailViewV1): TaskSessionDetailViewV1 | undefined;
};

beforeEach(() => {
  expect(createHash("sha256").update(bytes).digest("hex")).toBe("f3859d04586d0355ee77eb5ab2c780337074be908e3b0144d66e37e91b31e97b");
  if (process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC === "1") {
    for (const source of original.provenance) {
      const raw = readFileSync(source.path);
      expect(raw.length).toBe(source.bytes);
      expect(statSync(source.path).mode & 0o777).toBe(source.mode);
      expect(createHash("sha256").update(raw).digest("hex")).toBe(source.sha256);
    }
    const rows = readJsonl(`${original.original_root}/ipc.jsonl`).trim().split("\n").map(line => JSON.parse(line));
    expect(rows.find(row => row.event === "response" && row.id === 75)).toEqual(original.early_response);
    const cache = `${original.original_root}/profile/home/.onepix/cache/standard-pipeline-fixture-utility-events.jsonl`;
    const events = readFileSync(cache, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(events.find(row => row.type === "task-session.changed" && row.timestamp === original.late_event.timestamp)).toEqual(original.late_event);
  }
  expect(early.task_session_id).toBe(late.task_session_id);
  expect(early.creation_document).toEqual(late.creation_document);
  expect(early.creation?.pending_review).toEqual(late.creation?.pending_review);
  expect(early.creation?.phase_preview).toEqual(late.creation?.phase_preview);
});

it("rejects the literal early rough-cut preview while its selected original run is still running", () => {
  expect(early.creation?.pending_review?.stage).toBe("rough_cut");
  expect(early.creation?.phase_preview).toBeDefined();
  expect(early.runs.at(-1)).toMatchObject({ selected: true, status: "running" });
  expect(roughCutReviewSnapshot(early)).toBeUndefined();
});

it("accepts the literal later coherent review and preserves that exact successful snapshot", () => {
  expect(late.creation?.aggregate_revision).toBe(19);
  expect(late.runs.at(-1)).toMatchObject({ selected: true, status: "awaiting_review" });
  expect(roughCutReviewSnapshot(late)).toBe(late);
});

it("does not overwrite either original snapshot while a later successful observation is selected", () => {
  const savedEarly = structuredClone(early), savedLate = structuredClone(late);
  let observed: TaskSessionDetailViewV1 | undefined;
  for (const candidate of [early, late]) {
    observed = roughCutReviewSnapshot(candidate);
    if (observed) break;
  }
  expect(observed).toBe(late);
  expect(early).toEqual(savedEarly);
  expect(late).toEqual(savedLate);
});
