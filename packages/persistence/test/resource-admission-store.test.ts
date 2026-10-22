import { lstat, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ResourceOwnerCommit } from "@onepix/application";
import { FileResourceIntentAdmissionStore } from "../src/resource-admission-store.js";
import { FileResourceOwnerRepository, resourceContentDigest } from "../src/resource-owner-store.js";
import * as atomic from "../src/atomic-json.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, {
    recursive: true,
    force: true
  })));
});
async function root() {
  const path = await mkdtemp(join(tmpdir(), "onepix-resource-intent-"));
  roots.push(path);
  return path;
}
const body = z.object({
  text: z.string()
}).strict();
const scope = {
  kind: "global"
} as const;
const context = {
  actor: "agent" as const,
  task_scope: scope,
  allow_global: true, allow_global_write: true,
  operation_id: "resource_operation_original",
  timestamp: "2026-09-07T01:00:00Z"
};
const identity = {
  kind: "memory" as const,
  id: "memory.story",
  scope
};
function command(): ResourceOwnerCommit<z.infer<typeof body>> {
  const content = {
    metadata: {
      schema_version: 1 as const,
      ref: {
        ...identity,
        revision: 0,
        digest: "0".repeat(64)
      },
      name: "Story",
      summary: "Keep sentences short",
      applicability: {
        stages: [],
        tags: [],
        languages: [],
        condition: "Narration"
      },
      origin: "agent" as const,
      dependencies: [],
      created_at: context.timestamp,
      updated_at: context.timestamp
    },
    body: {
      text: "Short sentences"
    }
  };
  content.metadata.ref.digest = resourceContentDigest(content);
  const ref = content.metadata.ref;
  return {
    schema_version: 1,
    action: "create",
    primary: {
      kind: "content",
      expected_revision: null,
      expected_state_revision: null,
      content,
      state: {
        ref,
        state_revision: 0,
        status: {
          lifecycle: "live",
          requested_enabled: false,
          effective_ref: null,
          validation: {
            state: "unverified",
            ref,
            issues: []
          },
          projection: {
            state: "not_required",
            ref,
            issues: []
          }
        }
      }
    },
    default_changes: []
  };
}
function store(path: string) {
  return new FileResourceIntentAdmissionStore({
    root: path,
    kind: "memory",
    body,
    isSystemId: (_kind, id) => id === "memory.builtin"
  });
}
const intent = () => ({
  intent_digest: "a".repeat(64),
  reason: "User prefers shorter narration",
  command: command()
});
describe("durable typed resource intent admission", () => {
  it("reads absent original intent evidence without creating storage", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "onepix-resource-intent-read-"));
    for (const path of [fixture, join(fixture, "missing")]) {
      expect(await store(path).get(context, context.operation_id, intent().intent_digest)).toEqual({ status: "ok", value: undefined });
      expect(await store(path).readOriginal(context, context.operation_id)).toEqual({ status: "ok", value: undefined });
      await expect(lstat(join(path, "resource-memory-intents-v1"))).rejects.toMatchObject({ code: "ENOENT" });
      if (path !== fixture) await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
  it("reads actual immutable admission without directory creation or sync", async () => {
    const path = await mkdtemp(join(tmpdir(), "onepix-resource-intent-existing-"));
    const original = await store(path).admit(context, intent()); expect(original.status).toBe("ok");
    const ensure = vi.spyOn(atomic, "ensureTasksRoot"), sync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
    try {
      expect(await store(path).get(context, context.operation_id, intent().intent_digest)).toEqual(original);
      expect(await store(path).readOriginal(context, context.operation_id)).toEqual(original);
      expect(ensure).not.toHaveBeenCalled(); expect(sync).not.toHaveBeenCalled();
    } finally { ensure.mockRestore(); sync.mockRestore(); }
  });
  it("recovers the original command and receipt after admission interruption, restart and later trash", async () => {
    const path = await root();
    const saved = await store(path).admit(context, intent());
    expect(saved.status).toBe("ok");
    if (saved.status !== "ok") return;
    const admitted = saved.value;
    const repository = () => new FileResourceOwnerRepository({
      root: path,
      kind: "memory",
      body,
      isSystemId: () => false
    });
    expect(await repository().get(context, identity)).toMatchObject({
      status: "ok",
      value: undefined
    });
    const recovered = await store(path).get(context, context.operation_id, intent().intent_digest);
    expect(recovered).toEqual(saved);
    const commitContext = {
      ...context,
      timestamp: admitted.admitted_at,
      command_digest: admitted.command_digest
    };
    const receipt = await repository().commit(commitContext, admitted.command);
    expect(receipt.status).toBe("ok");
    const state = admitted.command.primary!.state;
    const trash: ResourceOwnerCommit<z.infer<typeof body>> = {
      schema_version: 1,
      action: "trash",
      primary: {
        kind: "state",
        expected_revision: 0,
        expected_state_revision: 0,
        state: {
          ...state,
          state_revision: 1,
          status: {
            ...state.status,
            lifecycle: "trashed"
          }
        }
      },
      default_changes: []
    };
    const nextContext = {
      ...context,
      operation_id: "resource_operation_trash",
      timestamp: "2026-09-07T02:00:00Z"
    };
    const next = await store(path).admit(nextContext, {
      ...intent(),
      intent_digest: "b".repeat(64),
      command: trash
    });
    expect(next.status).toBe("ok");
    if (next.status !== "ok") return;
    expect((await repository().commit({
      ...nextContext,
      command_digest: next.value.command_digest
    }, next.value.command)).status).toBe("ok");
    const recomputed = intent();
    recomputed.command = trash;
    const retry = await store(path).admit({
      ...context,
      timestamp: nextContext.timestamp
    }, recomputed);
    expect(retry).toEqual(saved);
    expect(await repository().commit(commitContext, admitted.command)).toEqual(receipt);
    expect(await repository().get(context, identity)).toMatchObject({
      status: "ok",
      value: {
        state: {
          state_revision: 1,
          status: {
            lifecycle: "trashed"
          }
        }
      }
    });
  });
  it("chooses one immutable same-intent admission under concurrent resolution and rejects changed intent or caller", async () => {
    const path = await root();
    const [a, b] = await Promise.all([store(path).admit(context, intent()), store(path).admit({
      ...context,
      timestamp: "2026-09-07T03:00:00Z"
    }, intent())]);
    expect(a.status).toBe("ok");
    expect(b).toEqual(a);
    expect(await store(path).admit(context, {
      ...intent(),
      intent_digest: "f".repeat(64)
    })).toMatchObject({
      status: "error",
      error: {
        code: "operation_conflict"
      }
    });
    expect(await store(path).get({
      ...context,
      actor: "user"
    }, context.operation_id, intent().intent_digest)).toMatchObject({
      status: "error",
      error: {
        code: "operation_conflict"
      }
    });
    expect(await store(path).get({
      ...context,
      task_scope: {
        kind: "project",
        project_id: `project_${"a".repeat(26)}`
      }
    }, context.operation_id, intent().intent_digest)).toMatchObject({
      status: "error",
      error: {
        code: "operation_conflict"
      }
    });
    expect(await store(path).get({
      ...context,
      allow_global: false
    }, context.operation_id, intent().intent_digest)).toMatchObject({
      status: "error",
      error: {
        code: "scope_denied"
      }
    });
  });
  it("detaches commands before awaiting and fences quarantined original evidence", async () => {
    const path = await root();
    const input = intent();
    const expected = structuredClone(input.command);
    const pending = store(path).admit(context, input);
    if (input.command.primary?.kind === "content") input.command.primary.content.body.text = "mutated";
    const saved = await pending;
    expect(saved).toMatchObject({
      status: "ok",
      value: {
        command: expected
      }
    });
    const directory = join(path, "resource-memory-intents-v1");
    const filename = (await readdir(directory)).find(name => name.endsWith(".json"))!;
    await rename(join(directory, filename), join(directory, `${filename}.test.bad`));
    expect(await store(path).admit(context, intent())).toMatchObject({
      status: "error",
      error: {
        code: "recovery_required"
      }
    });
    expect((await readdir(directory)).filter(name => name.endsWith(".json"))).toEqual([]);
  });
});

it("reads original admission by host operation while preserving caller binding and corrupt-vs-missing", async () => {
 const path=await root(),admissions=store(path);
 expect(await admissions.readOriginal(context,context.operation_id)).toEqual({status:"ok",value:undefined});
 const saved=await admissions.admit(context,intent());
 expect(await store(path).readOriginal(context,context.operation_id)).toEqual(saved);
 expect(await admissions.readOriginal({...context,actor:"user"},context.operation_id)).toMatchObject({status:"error",error:{code:"operation_conflict"}});
 expect(await admissions.readOriginal({...context,task_scope:{kind:"project",project_id:`project_${"p".repeat(26)}`}},context.operation_id)).toMatchObject({status:"error",error:{code:"operation_conflict"}});
 const folder=join(path,"resource-memory-intents-v1"),files=await readdir(folder);
 const original=files.find(file=>file.endsWith(".json"))!;
 await rename(join(folder,original),join(folder,original+".test.bad"));
 expect(await admissions.readOriginal(context,context.operation_id)).toMatchObject({status:"error",error:{code:"recovery_required"}});
});
