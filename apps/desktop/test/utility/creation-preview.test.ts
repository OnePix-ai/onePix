import { it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { FsArtifactStore } from "@onepix/persistence";
import { artifactRefSchema, taskIdSchema } from "@onepix/domain";
import { materializeCreationPreview } from "../../src/utility/task-session/creation-preview.js";
it("materializes only verified owned bytes and rejects a forged digest or owner", async () => {
  const root = await mkdtemp(join(tmpdir(), "onepix-stage-preview-"));
  try {
    const clock = {
        now: () => new Date("2026-09-19T00:00:00Z")
      },
      store = new FsArtifactStore(root, clock);
    const task_id = taskIdSchema.parse(`task_${"a".repeat(26)}`),
      bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const digest = createHash("sha256").update(bytes).digest("hex");
    await store.put({
      task_id,
      bytes,
      kind: "image",
      path: "image/source.png"
    });
    const ref = artifactRefSchema.parse({
      schema_version: 1,
      task_id,
      kind: "image",
      id: `art_${"a".repeat(26)}`,
      digest
    });
    const preview = await materializeCreationPreview({
      artifacts: store,
      clock,
      verifyOwner: async () => {}
    }, ref);
    expect(preview).toMatchObject({
      task_id,
      digest,
      media_type: "image/png"
    });
    expect(Array.from((await store.get(task_id, `previews/${digest}.png`))!)).toEqual(Array.from(bytes));
    await expect(materializeCreationPreview({
      artifacts: store,
      clock,
      verifyOwner: async () => {
        throw Error("owner_mismatch");
      }
    }, ref)).rejects.toThrow("owner_mismatch");
    await expect(materializeCreationPreview({
      artifacts: store,
      clock,
      verifyOwner: async () => {}
    }, artifactRefSchema.parse({
      ...ref,
      digest: "0".repeat(64)
    }))).rejects.toThrow();
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});
