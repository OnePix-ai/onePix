import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as persistence from "../src/index.js";
import { canonicalCreationValue, pipelineTerminalRecordSchema } from "@onepix/application";
import { pipelineRunCompositionFixture } from "../../application/test/pipeline-run-composition-fixture.js";
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
it("retains original terminal request and output immutably and rejects replaced source evidence", async () => {
  expect(persistence).toHaveProperty("FilePipelineTerminalStore");
  const root = await mkdtemp(join(tmpdir(), "onepix-terminal-owner-"));
  try {
    const fixture = pipelineRunCompositionFixture();
    const capture = { schema_version: 1, request: fixture.request, request_digest: digest(fixture.request), checkpoint: { ...fixture.checkpoint, completed_stage: "finalize", next_stage: null, original_request: fixture.request, request_sha256: digest(fixture.request) }, output: { final_video: "fixture" } };
    const record = pipelineTerminalRecordSchema.parse({ schema_version: 1, id: "terminal_original", run: fixture.run, workspace: fixture.workspace, workspace_root_digest: fixture.workspace_root_digest,
      capture, capture_digest: digest(capture), artifacts: [{ schema_version: 1, task_id: fixture.run.task_id, kind: "video", path: "media/final.mp4", sha256: "a".repeat(64), size: 200, created_at: fixture.run.created_at }] });
    const store = new persistence.FilePipelineTerminalStore(root);
    await store.admit(record);
    expect(await new persistence.FilePipelineTerminalStore(root).get(record.id)).toEqual(record);
    await expect(store.admit({ ...record, workspace_root_digest: "b".repeat(64) })).rejects.toThrow(/conflict/u);
    await expect(store.admit({ ...record, capture: { ...record.capture, output: { final_video: "replaced" } } })).rejects.toThrow(/digest/u);
    expect(await store.get(record.id)).toEqual(record);
  } finally { await rm(root, { recursive: true, force: true }); }
});
