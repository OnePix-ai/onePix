import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as persistence from "../src/index.js";
import { readAgentRecord, writeAgentRecord } from "../src/agent-record-file.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
it.each(["complete", "result_only", "agent_only", "agent_only_changed_identity", "misnamed_result", "changed_origin", "conflicting_result"])("retains one immutable planning origin across %s publication", async publication => {
  const root = await mkdtemp(join(tmpdir(), "creation-planning-store-"));
  try {
    const store = new persistence.FileCreationPlanningStore(root);
    const attempt = {
      schema_version: 2 as const,
      operation_id: "generate_1",
      task_session_id: `task_session_${"a".repeat(26)}`,
      scope: "global" as const,
      document: creationFixture(),
      input_revision: 0,
      aggregate_revision: 0,
      metadata_revision: 0,
      resource_catalog_revision: 0,
      journal_revision: 2,
      request_digest: "a".repeat(64),
      created_at: "2026-09-07T00:00:00Z"
    };
    await store.saveAttempt(attempt);
    await store.saveAttempt(attempt);
    await expect(store.saveAttempt({
      ...attempt,
      request_digest: "b".repeat(64)
    })).rejects.toThrow("planning_identity_conflict");
    const binding = {
      schema_version: 2 as const,
      attempt,
      agent_session_id: `agt_${"b".repeat(32)}`,
      bundle_digest: "b".repeat(64),
      context_digest: "c".repeat(64),
      plan_id: `pln_${"d".repeat(32)}`,
      created_at: attempt.created_at
    };
    const resultKey = `result_${createHash("sha256").update(attempt.operation_id).digest("hex")}`;
    const agentKey = `agent_${createHash("sha256").update(binding.agent_session_id).digest("hex")}`;
    if (publication === "misnamed_result") {
      await writeAgentRecord(root, "creation-planning-v2", "wrong_result_identifier", binding);
      await expect(store.getBinding(binding.agent_session_id)).rejects.toThrow("record_quarantined");
      return;
    }
    if (publication === "changed_origin") {
      await writeAgentRecord(root, "creation-planning-v2", resultKey, { ...binding, attempt: { ...attempt, journal_revision: 3 } });
      await expect(store.getBinding(binding.agent_session_id)).rejects.toThrow("planning_origin_mismatch");
      expect(await store.getAttempt(attempt.operation_id)).toEqual(attempt);
      return;
    }
    if (publication === "conflicting_result") {
      await writeAgentRecord(root, "creation-planning-v2", resultKey, binding);
      await writeAgentRecord(root, "creation-planning-v2", agentKey, { ...binding, bundle_digest: "e".repeat(64) });
      await expect(store.getBinding(binding.agent_session_id)).rejects.toThrow("planning_identity_conflict");
      await expect(store.getResult(attempt.operation_id)).rejects.toThrow("planning_identity_conflict");
      return;
    }
    if (publication === "complete") await store.saveBinding(binding);
    else await writeAgentRecord(root, "creation-planning-v2", publication === "result_only" ? resultKey : agentKey, binding);
    const restarted = new persistence.FileCreationPlanningStore(root);
    expect(await restarted.getResult(attempt.operation_id)).toEqual(binding);
    expect(await restarted.getBinding(binding.agent_session_id)).toEqual(binding);
    expect(await restarted.getBinding(`agt_${"f".repeat(32)}`)).toBeUndefined();
    if (publication === "agent_only_changed_identity") {
      const otherId = `agt_${"f".repeat(32)}`;
      const otherKey = `agent_${createHash("sha256").update(otherId).digest("hex")}`;
      await expect(restarted.saveBinding({ ...binding, agent_session_id: otherId })).rejects.toThrow("planning_identity_conflict");
      expect(await readAgentRecord(root, "creation-planning-v2", agentKey, value => value, () => agentKey)).toEqual(binding);
      expect(await readAgentRecord(root, "creation-planning-v2", resultKey, value => value, () => resultKey)).toBeUndefined();
      expect(await readAgentRecord(root, "creation-planning-v2", otherKey, value => value, () => otherKey)).toBeUndefined();
      expect(await restarted.getResult(attempt.operation_id)).toEqual(binding);
    }
    await restarted.saveBinding(binding);
    expect(await readAgentRecord(root, "creation-planning-v2", resultKey, value => value, () => resultKey)).toEqual(binding);
    expect(await readAgentRecord(root, "creation-planning-v2", agentKey, value => value, () => agentKey)).toEqual(binding);
    await expect(restarted.saveBinding({
      ...binding,
      bundle_digest: "e".repeat(64)
    })).rejects.toThrow("planning_identity_conflict");
    await expect(restarted.saveBinding({
      ...binding,
      attempt: {
        ...attempt,
        journal_revision: 3
      }
    })).rejects.toThrow("planning_origin_mismatch");
  } finally {
    await rm(root, {
      recursive: true,
      force: true
    });
  }
});
