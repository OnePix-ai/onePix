import { expect, it } from "vitest";
import { parseCreationDecision, workspaceCommandSchema } from "@onepix/agent-contracts";
import { creationSourceAdoptInputSchema } from "@onepix/application";
import { nextSourceStep } from "../src/creation-source-batch.js";
import { sourceBatchFixture } from "./creation-source-batch-fixture.js";

it("[agent-perf] stages eight exact local media imports and adoptions with a single document revision", () => {
  const { plan, outputs, document, message, sources } = sourceBatchFixture(8);
  const original = structuredClone({ plan, outputs, document });
  const at = (step: number) => parseCreationDecision(nextSourceStep(plan, outputs.slice(0, step), document, message));
  const decision = { schema_version: 2, assistant_message: message };
  for (const [index, { file, stat, imported }] of sources.entries()) {
    const base = { schema_version: 1, root_id: file.root_id, path: file.path };
    const command = (id: string, input: unknown) => ({ ...decision, type: "command", tool: { id, version: "1.0.0" }, input });
    expect(at(index * 3)).toEqual(command("workspace.stat", workspaceCommandSchema.parse({ ...base, operation: "stat" })));
    expect(at(index * 3 + 1)).toEqual(command("workspace.import", workspaceCommandSchema.parse({
      ...base, operation: "import", expected_sha256: stat.sha256,
    })));
    expect(at(index * 3 + 2)).toEqual(command("creation.source.adopt", creationSourceAdoptInputSchema.parse({
      schema_version: 1, import_operation_id: imported.operation_id,
    })));
  }
  const artifacts = sources.map(({ file, adopted: { artifact } }) => ({
    id: file.id, revision: 1, kind: artifact.kind, digest: artifact.digest, content: artifact, dependencies: [],
  }));
  expect(at(outputs.length)).toEqual({
    ...decision, type: "revise_document",
    document: { ...document, revision: document.revision + 1, artifacts: [...document.artifacts, ...artifacts] },
  });
  expect({ plan, outputs, document }).toEqual(original);
});

it("validates the entire plan before the first stat and rejects replay onto an existing artifact id", () => {
  const { plan, document, message } = sourceBatchFixture();
  const first = plan.files[0]!;
  const second = plan.files[1]!;
  for (const files of [
    [], [first, { ...second, id: first.id }], [first, { ...second, id: document.artifacts[0]!.id }],
    [first, { ...second, path: first.path }], [first, { ...second, root_id: "" }],
    [first, { ...second, path: "../outside.wav" }], [first, { ...second, path: "notes.md" }],
    sourceBatchFixture(9).plan.files,
  ]) {
    expect(() => nextSourceStep({ files }, [], document, message)).toThrow(/^source_batch_[a-z_]+$/u);
  }
});

it("refuses malformed or stale stat, import and adoption proofs before issuing the next operation", () => {
  const { plan, outputs, document, message, sources } = sourceBatchFixture();
  const { stat, imported, adopted } = sources[0]!;
  const alt = "e".repeat(64);
  const bad = (...proofs: unknown[]) => {
    expect(() => nextSourceStep(plan, proofs, document, message)).toThrow(/^source_batch_[a-z_]+$/u);
  };
  bad(null);
  bad({ ...stat, sha256: "not-a-digest" });
  for (const patch of [
    { kind: "directory" }, { relative_path: "other.jpeg" }, { label: "other.jpeg" },
    { media_type: "image/png" }, { size: -1 }, { size: 0 }, { size: 100_000_000 },
  ]) bad({ ...stat, node: { ...stat.node, ...patch } });
  for (const patch of [
    { status: "retained" }, { status: "conflict" }, { status: "denied" }, { operation_id: "" },
    { sha256: alt }, { display_name: "other.jpeg" }, { byte_count: 10 }, { resource: null },
    { resource: { ...imported.resource, digest: alt } }, { trash_operation_id: alt },
  ]) bad(stat, { ...imported, ...patch });
  for (const patch of [
    { source: { ...adopted.source, root_id: "another_root" } },
    { source: { ...adopted.source, path: "other.jpeg" } },
    { source: { ...adopted.source, digest: alt } },
    { origin: {} }, { artifact: { ...adopted.artifact, digest: alt } },
    { artifact: { ...adopted.artifact, task_id: "task_foreign" } },
    { artifact: { ...adopted.artifact, id: `art_${"1".repeat(26)}` } },
    { record: { ...adopted.record, size: 1 } }, { record: { ...adopted.record, sha256: alt } },
    { record: { ...adopted.record, task_id: "task_foreign" } },
    { record: { ...adopted.record, path: "adopted/other.jpg" } },
    { record: { ...adopted.record, kind: "video" }, artifact: { ...adopted.artifact, kind: "video" } },
  ]) bad(stat, imported, { ...adopted, ...patch });
  bad(...outputs, ...outputs);
  bad(stat, imported, { ...adopted, source: { ...adopted.source, path: "mismatch.jpeg" } }, ...outputs.slice(3));
  const second = sources[1]!;
  bad(...outputs.slice(0, 4), { ...second.imported, operation_id: imported.operation_id });
  bad(...outputs.slice(0, 4), { ...second.imported, binding_sha256: imported.binding_sha256 });
  bad(...outputs.slice(0, 4), { ...second.imported, resource: { ...second.imported.resource, id: imported.resource.id } });
  bad(...outputs.slice(0, 4), { ...second.imported, resource: { ...second.imported.resource, task_id: "task_foreign" } });
  bad(...outputs.slice(0, 5), { ...second.adopted, origin: { workspace_adoption: {
    ...second.adopted.origin.workspace_adoption, receipt_digest: adopted.origin.workspace_adoption.receipt_digest,
  } } });
  bad(...outputs.slice(0, 5), { ...second.adopted, origin: adopted.origin, artifact: { ...second.adopted.artifact, id: adopted.artifact.id },
    record: { ...second.adopted.record, path: adopted.record.path.replace(".jpg", ".wav") } });
});

it("accepts restored media receipts without optional MIME hints and guards against binding the same proof twice", () => {
  const { plan, outputs, document, message, sources } = sourceBatchFixture(1);
  const { stat, adopted } = sources[0]!;
  const { media_type: _mime, ...node } = stat.node;
  const successful = nextSourceStep(plan, [{ ...stat, node }, ...outputs.slice(1)], document, message);
  expect(successful.type).toBe("revise_document");
  if (successful.type !== "revise_document") throw Error("missing revision");
  expect(successful.document.artifacts.at(-1)?.content).toEqual(adopted.artifact);
  const replay = { files: [{ ...plan.files[0]!, id: "replacement" }] };
  expect(() => nextSourceStep(replay, outputs, successful.document, message)).toThrow("source_batch_adoption_mismatch");
});
