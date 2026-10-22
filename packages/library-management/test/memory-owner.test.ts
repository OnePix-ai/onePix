import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { ResourceMutationContext, ResourceResult } from "@onepix/application";
import { FileResourceIntentAdmissionStore } from "../../persistence/src/resource-admission-store.js";
import { FileResourceOwnerRepository } from "../../persistence/src/resource-owner-store.js";
import { canonicalAgentJson } from "../../persistence/src/agent-record-file.js";
import { MemoryResourceOwner, memoryResourceBodySchema, type MemoryResourceBody } from "../src/memory-owner.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, {
    recursive: true,
    force: true
  })));
});
const scope = {
  kind: "global"
} as const;
const identity = {
  id: "memory.narration",
  kind: "memory",
  scope
} as const;
const fields = {
  name: "Narration",
  summary: "Keep narration concise",
  applicability: {
    stages: [],
    tags: [],
    languages: ["zh"],
    condition: "Voiceover"
  }
};
const message = {
  task_session_id: "task_session_00000000000000000000000000",
  event_id: "task_session_event_00000000000000000000000000",
  digest: "a".repeat(64),
  excerpt: "Use short sentences."
};
const explicit = (): MemoryResourceBody => ({
  schema_version: 1,
  preference_key: "narration.length",
  content: "Use short sentences.",
  basis: "explicit",
  evidence: [{
    kind: "user_message",
    ...message
  }],
  merged_sources: []
});
const timestamp = "2026-09-07T01:00:00Z";
const context = (name: string): ResourceMutationContext => ({
  actor: "agent",
  task_scope: scope,
  allow_global: true, allow_global_write: true,
  operation_id: `resource_operation_${name}`,
  timestamp
});
function value<T>(result: ResourceResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result.error));
  return result.value;
}
async function setup(options: {
  readonly beforeResolve?: () => Promise<void>;
  readonly evidenceScope?: {
    kind: "project";
    project_id: string;
  };
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "onepix-memory-owner-"));
  roots.push(root);
  let resolveCount = 0;
  const create = (hooks?: {
    readonly afterAppend?: () => Promise<void>;
  }) => {
    const repository = new FileResourceOwnerRepository({
      root,
      kind: "memory",
      body: memoryResourceBodySchema,
      isSystemId: (_kind, id) => id === "memory.system",
      ...(hooks ? {
        hooks
      } : {})
    });
    const admissions = new FileResourceIntentAdmissionStore({
      root,
      kind: "memory",
      body: memoryResourceBodySchema,
      isSystemId: (_kind, id) => id === "memory.system"
    });
    return new MemoryResourceOwner({
      repository,
      admissions,
      isSystemId: (_kind, id) => id === "memory.system",
      digests: {
        digest: async input => createHash("sha256").update(canonicalAgentJson(input)).digest("hex")
      },
      evidence: {
        resolve: async (_context, source) => {
          resolveCount++;
          await options.beforeResolve?.();
          return source.event_id === message.event_id && source.digest === message.digest ? {
            speaker: "user",
            text: message.excerpt,
            task_session_id: message.task_session_id,
            event_id: message.event_id,
            digest: message.digest,
            scope: options.evidenceScope ?? scope,
            preference: {
              key: explicit().preference_key,
              content: explicit().content
            }
          } : undefined;
        }
      }
    });
  };
  return {
    create,
    count: () => resolveCount
  };
}
const createIntent = (body = explicit()) => ({
  schema_version: 1,
  action: "create",
  identity,
  fields,
  body,
  reason: "Keep the user's stable narration preference"
});
describe("typed autonomous memory ownership", () => {
  it("validates real user evidence, uses custom defaults and completes versioned trash/restore without a human approval", async () => {
    const {
      create
    } = await setup();
    const owner = create();
    const saved = value(await owner.mutate(context("save"), createIntent()));
    expect(saved.receipt.result).toMatchObject({
      saved: true,
      validation: "unverified",
      enabled: false
    });
    let current = value(await owner.get(context("read"), identity))!;
    const original = current.content.metadata.ref;
    const validated = value(await owner.mutate(context("validate"), {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 0,
      expected_state_revision: current.state.state_revision,
      reason: "Resolve the user's actual preference message"
    }));
    expect(validated.settlement).toBe("settled");
    expect(validated.completion_receipt?.result).toMatchObject({
      validation: "passed",
      projection: "not_required",
      enabled: true
    });
    const slot = {
      scope,
      kind: "memory",
      purpose: "narration"
    } as const;
    value(await owner.mutate(context("default"), {
      schema_version: 1,
      action: "set_default",
      change: {
        slot,
        expected_revision: null,
        target: original
      },
      reason: "Use this custom preference by default"
    }));
    const candidate: MemoryResourceBody = {
      ...explicit(),
      content: "Use elaborate sentences.",
      basis: "inferred",
      evidence: [{
        kind: "inference",
        rationale: "One script used longer sentences"
      }]
    };
    value(await owner.mutate(context("update"), {
      ...createIntent(candidate),
      action: "update",
      expected_revision: 0
    }));
    current = value(await create().get(context("read"), identity))!;
    expect(current.state.status.effective_ref).toEqual(original);
    const weak = value(await owner.mutate(context("validate_candidate"), {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Check whether this is stable evidence"
    }));
    expect(weak.completion_receipt?.result).toMatchObject({
      validation: "pending",
      enabled: true
    });
    current = value(await owner.get(context("read"), identity))!;
    const trash = {
      schema_version: 1,
      action: "trash",
      identity,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Remove the custom preference"
    };
    expect(await owner.mutate(context("trash_conflict"), trash)).toMatchObject({
      status: "error",
      error: {
        code: "dependency_conflict"
      }
    });
    value(await owner.mutate(context("trash"), {
      ...trash,
      default_changes: [{
        slot,
        expected_revision: 0,
        target: null
      }]
    }));
    current = value(await owner.get(context("read"), identity))!;
    expect(current.state.status.lifecycle).toBe("trashed");
    expect(value(await owner.readRevision(context("read"), original))?.body.content).toBe(explicit().content);
    value(await owner.mutate(context("restore"), {
      schema_version: 1,
      action: "restore",
      identity,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Restore the identity from trash"
    }));
    current = value(await owner.get(context("read"), identity))!;
    value(await owner.mutate(context("restore_content"), {
      schema_version: 1,
      action: "restore_content_version",
      identity,
      source: original,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Restore the earlier content as a new version"
    }));
    current = value(await owner.get(context("read"), identity))!;
    expect(current.content.metadata.ref.revision).toBe(2);
    expect(current.content.body).toEqual(explicit());
    expect(value(await create().mutate({
      ...context("save"),
      timestamp: "2026-09-07T05:00:00Z"
    }, createIntent()))).toEqual(saved);
    expect(value(await owner.history(context("read"), identity, {
      limit: 64
    })).items.map(ref => ref.revision)).toEqual([0, 1, 2]);
  });
  it("does not treat a model's explicit-evidence label as verification, and keeps candidates readable", async () => {
    const {
      create,
      count
    } = await setup();
    const owner = create();
    value(await owner.mutate(context("spoof"), createIntent({
      ...explicit(),
      evidence: [{
        kind: "user_message",
        ...message,
        digest: "b".repeat(64)
      }]
    })));
    const validate = {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Verify the cited user message"
    };
    const result = value(await owner.mutate(context("verify_spoof"), validate));
    expect(result.completion_receipt?.result).toMatchObject({
      saved: true,
      validation: "failed",
      enabled: false
    });
    expect(value(await create().mutate(context("verify_spoof"), validate))).toEqual(result);
    expect(count()).toBe(2);
    expect(value(await owner.get(context("read"), identity))?.content.body.content).toBe(explicit().content);
    expect(await owner.mutate(context("protected"), {
      ...createIntent(),
      identity: {
        ...identity,
        id: "memory.system"
      }
    })).toMatchObject({
      status: "error",
      error: {
        code: "protected_resource"
      }
    });
    expect(await owner.mutate(context("actor_spoof"), {
      ...createIntent(),
      actor: "system"
    })).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed"
      }
    });
  });
  it("clones custom content and merges exact source evidence without rewriting source history", async () => {
    const {
      create
    } = await setup();
    const owner = create();
    value(await owner.mutate(context("first"), createIntent()));
    const original = value(await owner.get(context("read"), identity))!.content.metadata.ref;
    const secondIdentity = {
      ...identity,
      id: "memory.second"
    };
    value(await owner.mutate(context("clone"), {
      schema_version: 1,
      action: "clone",
      identity: secondIdentity,
      source: original,
      reason: "Try a separate preference"
    }));
    let second = value(await owner.get(context("read"), secondIdentity))!;
    expect(second.content.metadata.derived_from).toEqual(original);
    const secondBody: MemoryResourceBody = {
      ...explicit(),
      basis: "inferred",
      evidence: [{
        kind: "inference",
        rationale: "A second narration attempt"
      }]
    };
    value(await owner.mutate(context("revise_second"), {
      ...createIntent(secondBody),
      action: "update",
      identity: secondIdentity,
      expected_revision: 0
    }));
    second = value(await owner.get(context("read"), secondIdentity))!;
    const merged = {
      ...secondBody,
      merged_sources: [original, second.content.metadata.ref]
    };
    value(await owner.mutate(context("merge"), {
      ...createIntent(merged),
      action: "update",
      expected_revision: 0
    }));
    const current = value(await owner.get(context("read"), identity))!;
    expect(current.content.body.evidence).toEqual([secondBody.evidence[0], explicit().evidence[0]]);
    expect(current.content.metadata.dependencies).toEqual(merged.merged_sources);
    expect(value(await owner.readRevision(context("read"), original))?.body).toEqual(explicit());
    expect(await owner.mutate(context("stale_merge"), {
      ...createIntent(merged),
      action: "update",
      expected_revision: 0
    })).toMatchObject({
      status: "error",
      error: {
        code: "revision_conflict"
      }
    });
    expect(await owner.mutate(context("remove_source"), {
      schema_version: 1,
      action: "trash",
      identity: secondIdentity,
      expected_revision: second.state.ref.revision,
      expected_state_revision: second.state.state_revision,
      reason: "Remove a referenced source"
    })).toMatchObject({
      status: "error",
      error: {
        code: "dependency_conflict"
      }
    });
  });
  it("recovers a committed validation intent after lost acknowledgement without revalidating a settled operation", async () => {
    const {
      create,
      count
    } = await setup();
    value(await create().mutate(context("create"), createIntent()));
    const intent = {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Verify original evidence"
    };
    expect(await create({
      afterAppend: async () => {
        throw new Error("lost acknowledgement");
      }
    }).mutate(context("validate"), intent)).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect(count()).toBe(1);
    const current = value(await create().get(context("read"), identity))!;
    expect(current.state.state_revision).toBe(1);
    expect(current.state.status.validation.state).toBe("pending");
    const completed = value(await create().mutate(context("validate"), intent));
    expect(completed.completion_receipt?.result).toMatchObject({
      enabled: true
    });
    expect(count()).toBe(2);
    value(await create().mutate(context("disable"), {
      schema_version: 1,
      action: "set_enabled",
      identity,
      expected_revision: 0,
      expected_state_revision: 2,
      enabled: false,
      reason: "Stop applying this preference"
    }));
    expect(value(await create().mutate(context("validate"), intent))).toEqual(completed);
    expect(count()).toBe(2);
    expect(value(await create().get(context("read"), identity))?.state.status.effective_ref).toBeNull();
  });
  it("retains newer content when validation finishes after another owner update", async () => {
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    let blockNext = false;
    const {
      create
    } = await setup({
      beforeResolve: async () => {
        if (!blockNext) return;
        blockNext = false;
        entered();
        await gate;
      }
    });
    value(await create().mutate(context("create"), createIntent()));
    const intent = {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Check the old evidence"
    };
    blockNext = true;
    const pending = create().mutate(context("validate"), intent);
    await started;
    const nextBody = {
      ...explicit(),
      content: "A newer preference remains a candidate"
    };
    value(await create().mutate(context("newer"), {
      ...createIntent(nextBody),
      action: "update",
      expected_revision: 0
    }));
    release();
    expect(value(await pending).settlement).toBe("superseded");
    expect(value(await create().mutate(context("validate"), intent)).settlement).toBe("superseded");
    const current = value(await create().get(context("read"), identity))!;
    expect(current.content.body.content).toBe(nextBody.content);
    expect(current.state.ref.revision).toBe(1);
    expect(current.state.status.effective_ref).toBeNull();
  });
  it("rejects publishing actual project-private message evidence into a global memory before saving content", async () => {
    const evidenceScope = {
      kind: "project",
      project_id: `project_${"a".repeat(26)}`
    } as const;
    const {
      create
    } = await setup({
      evidenceScope
    });
    expect(await create().mutate({
      ...context("save"),
      task_scope: evidenceScope
    }, createIntent())).toMatchObject({
      status: "error",
      error: {
        code: "scope_denied"
      }
    });
    expect(value(await create().get(context("read"), identity))).toBeUndefined();
  });
  it("restores the last usable memory after a pending candidate is disabled and enabled across reconstruction", async () => {
    const test = await setup();
    value(await test.create().mutate(context("save"), createIntent()));
    value(await test.create().mutate(context("validate"), { schema_version: 1, action: "validate", identity, expected_revision: 0, expected_state_revision: 0, reason: "Verify the original stable preference" }));
    const original = value(await test.create().get(context("read"), identity))!.state.status.effective_ref;
    value(await test.create().mutate(context("candidate"), { ...createIntent({ ...explicit(), basis: "inferred", evidence: [{ kind: "inference", rationale: "An uncertain later preference" }] }), action: "update", expected_revision: 0 }));
    let current = value(await test.create().get(context("read"), identity))!;
    value(await test.create().mutate(context("pending"), { schema_version: 1, action: "validate", identity, expected_revision: 1, expected_state_revision: current.state.state_revision, reason: "Check the uncertain preference" }));
    for (const enabled of [false, true]) {
      current = value(await test.create().get(context("read"), identity))!;
      value(await test.create().mutate(context(enabled ? "enable" : "disable"), { schema_version: 1, action: "set_enabled", identity, expected_revision: 1, expected_state_revision: current.state.state_revision, enabled, reason: "Change only whether the validated preference is used" }));
    }
    current = value(await test.create().get(context("read"), identity))!;
    expect(current.state.status.effective_ref).toEqual(original);
    expect(current.state.status.validation.state).toBe("pending"); expect(current.state.ref.revision).toBe(1);
  });

});
