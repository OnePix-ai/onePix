import type { ResourceIdentity } from "@onepix/domain";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { ResourceAccessContext, ResourceMutationContext, ResourceResult } from "@onepix/application";
import { FileResourceIntentAdmissionStore } from "../../persistence/src/resource-admission-store.js";
import { FileResourceOwnerRepository } from "../../persistence/src/resource-owner-store.js";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { canonicalAgentJson } from "../../persistence/src/agent-record-file.js";
import { ToolRegistry } from "../../tools/src/registry.js";
import { SkillResourceOwner, skillResourceBodySchema, type SkillResourceBody, type SkillEvaluationPort, type SkillRuntimeSnapshot } from "../src/skill-owner.js";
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
  id: "video.pacing",
  kind: "skill",
  scope
} as const;
const fields = {
  name: "Pacing",
  summary: "Refine narration pacing",
  applicability: {
    stages: ["script"],
    tags: [],
    languages: ["zh"],
    condition: "Narration revision"
  }
};
const context = (name: string): ResourceMutationContext => ({
  actor: "agent",
  task_scope: scope,
  allow_global: true, allow_global_write: true,
  operation_id: `resource_operation_${name}`,
  timestamp: "2026-09-07T01:00:00Z"
});
const bytesDigest = {
  digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
};
function value<T>(result: ResourceResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result.error));
  return result.value;
}
const markdown = (method = "Read the draft. Split long sentences. Preserve facts.") => `---\nname: video.pacing\ndescription: Refine narration pacing\n---\n${method}`;
const body = (): SkillResourceBody => ({
  schema_version: 1,
  manifest: {
    schema_version: 2,
    id: identity.id,
    version: "1.0.0",
    description: "Refine narration pacing",
    capabilities: ["script.edit"],
    dependencies: {
      commands: [],
      skills: []
    },
    permissions: {
      browser: false,
      scripts: false,
      credential_slots: [],
      network_hosts: [],
      workspace_prefixes: []
    },
    execution: {
      worker_role: "editor",
      max_turns: 4,
      max_retries: 1,
      completion_artifact_kinds: ["script"]
    }
  },
  markdown: markdown(),
  files: [],
  resource_dependencies: [],
  examples: [{
    id: "preserve-facts",
    input: "Rewrite a long sentence while keeping its two stated facts.",
    criteria: [{
      id: "facts",
      instruction: "Both original facts remain present without new claims."
    }, {
      id: "readability",
      instruction: "Each resulting sentence is easy to read aloud."
    }]
  }]
});
it("accepts bounded effect checks tied to every exact example criterion", () => {
  const candidate = body();
  candidate.examples = [{ id: "draft", input: "Revise the admitted draft", execution: { kind: "effect", schema_version: 1, checks: [{ id: "saved", kind: "workspace", operation: "write", path: "draft.txt", readback: true }] }, criteria: [{ id: "saved", instruction: "The original task output contains the revised draft." }] }];
  expect(skillResourceBodySchema.safeParse(candidate).success).toBe(false);
  candidate.examples[0]!.criteria[0]!.assessment = "deterministic";
  expect(skillResourceBodySchema.safeParse(candidate).success).toBe(true);
  const exact={schema_version:1 as const,literals:{schema_version:1,operation:"write",text:"Exact sample",expected_sha256:null},references:[{field:"root_id" as const,source:"workspace_root" as const},{field:"path" as const,source:"trial_path" as const,path:"draft.txt"}]};
  const withControlled=(controlled_input:unknown)=>({...candidate,examples:[{...candidate.examples[0],execution:{kind:"effect",schema_version:1,checks:[{id:"saved",kind:"workspace",operation:"write",path:"draft.txt",readback:true,controlled_input}]}}]});
  expect(skillResourceBodySchema.safeParse(withControlled(exact)).success).toBe(true);
  expect(skillResourceBodySchema.safeParse(withControlled({...exact,literals:{...exact.literals,root_id:"model-root"}})).success).toBe(false);
  expect(skillResourceBodySchema.safeParse(withControlled({...exact,references:[{field:"path",source:"workspace_root"}]})).success).toBe(false);
  expect(skillResourceBodySchema.safeParse(withControlled({...exact,literals:{text:"x".repeat(65536)}})).success).toBe(false);
  candidate.examples = [{ ...candidate.examples[0]!, execution: { kind: "effect", schema_version: 1, checks: [{ id: "other", kind: "workspace", operation: "write", path: "draft.txt", readback: true }] } }];
  expect(skillResourceBodySchema.safeParse(candidate).success).toBe(false);
});
it("accepts only a bounded opaque original trial reference on validation", async () => {
  const { resourceLifecycleIntentSchema } = await import("@onepix/application");
  const validate = { schema_version: 1, action: "validate", identity, expected_revision: 0, expected_state_revision: 0, trial_id: "trial_original_123", reason: "Check original effect evidence" };
  expect(resourceLifecycleIntentSchema.safeParse(validate).success).toBe(true);
  expect(resourceLifecycleIntentSchema.safeParse({ ...validate, trial_id: "../../other" }).success).toBe(false);
});
const createIntent = (input = body()) => ({
  schema_version: 1,
  action: "create",
  identity,
  fields,
  body: input,
  reason: "Save a reusable narration editing method"
});
async function setup(options: {
  evaluation?: SkillEvaluationPort;
  unavailable?: boolean;
  snapshot?: (context: ResourceAccessContext) => SkillRuntimeSnapshot;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "onepix-skill-owner-"));
  roots.push(root);
  const isSystemId = (_kind: string, id: string) => id === "video.system";
  const files = new FileResourceAttachmentStore({
    root,
    isSystemId
  });
  const calls: string[] = [];
  const evaluation: SkillEvaluationPort = options.evaluation ?? {
    reconcile: async (ctx, request) => {
      calls.push(ctx.operation_id);
      return {
        status: "ok",
        value: {
          ...request.binding,
          state: "completed",
          cases: request.examples.map(example => ({
            id: example.id,
            checks: example.criteria.map(criterion => ({
              id: criterion.id,
              passed: !request.bundle.files.find(file => file.path === "SKILL.md")!.content.includes("DROP FACTS"),
              evidence: "Fixture evaluator checks the supplied method against this criterion."
            }))
          }))
        }
      };
    }
  };
  const create = () => new SkillResourceOwner({
    repository: new FileResourceOwnerRepository({
      root,
      kind: "skill",
      body: skillResourceBodySchema,
      isSystemId
    }),
    admissions: new FileResourceIntentAdmissionStore({
      root,
      kind: "skill",
      body: skillResourceBodySchema,
      isSystemId
    }),
    isSystemId,
    files,
    bytesDigest,
    digests: {
      digest: async input => createHash("sha256").update(canonicalAgentJson(input)).digest("hex")
    },
    runtime: {
      snapshot: async context => options.snapshot?.(context) ?? {
        tools: new ToolRegistry(),
        commands: [],
        skills: [],
        capabilities: ["script.edit"],
        permissions: {
          browser: false,
          scripts: false,
          credential_slots: [],
          network_hosts: [],
          workspace_prefixes: []
        }
      }
    },
    ...(options.unavailable ? {} : {
      evaluation
    })
  });
  const validate = async (name: string, owner = create(), target: ResourceIdentity = identity) => {
    const current = value(await owner.get(context("read"), target))!;
    return owner.mutate(context(name), {
      schema_version: 1,
      action: "validate",
      identity: target,
      expected_revision: current.state.ref.revision,
      expected_state_revision: current.state.state_revision,
      reason: "Compile the exact method and evaluate every example"
    });
  };
  return {
    root,
    files,
    create,
    calls,
    validate
  };
}
describe("typed autonomous skill ownership", () => {
  it("reads the exact saved candidate for trial without treating it as effective", async () => {
    const { create } = await setup(), owner = create();
    value(await owner.mutate(context("save-trial"), createIntent()));
    const current = value(await owner.get(context("read-trial"), identity))!;
    expect(current.state.status.effective_ref).toBeNull();
    const candidate = value(await owner.readCandidateSource(context("read-trial"), current.state.ref));
    expect(candidate?.bundle.manifest.id).toBe(identity.id);
    expect(candidate?.examples).toHaveLength(1);
  });
  it("hydrates more than one MiB of controlled files, compiles with the real registry and activates only after all examples pass", async () => {
    const {
      files,
      create,
      calls,
      validate
    } = await setup();
    const input = body();
    for (let index = 0; index < 6; index++) {
      const bytes = new TextEncoder().encode(`Reference ${index}: ` + "a".repeat(200_000));
      input.files.push({
        path: `references/part-${index}.md`,
        encoding: "utf8",
        ref: value(await files.put(context(`file_${index}`), identity, {
          media_type: "text/markdown",
          bytes
        }))
      });
    }
    const saved = value(await create().mutate(context("save"), createIntent(input)));
    expect(saved.receipt.result).toMatchObject({
      validation: "unverified",
      enabled: false
    });
    expect(value(await create().loadEffective(context("read"), identity))).toBeUndefined();
    const checked = value(await validate("validate"));
    expect(checked.completion_receipt?.result).toMatchObject({
      validation: "passed",
      enabled: true
    });
    expect(calls).toEqual(["resource_operation_validate"]);
    const loaded = value(await create().loadEffective(context("read"), identity))!;
    expect(loaded.bundle.files).toHaveLength(7);
    expect(loaded.bundle.files.reduce((n, file) => n + file.size_bytes, 0)).toBeGreaterThan(1_048_576);
    expect(loaded.ref.revision).toBe(0);
  });
  it("preserves the previous effective method when changed behavior fails its examples, and replays exact settled results", async () => {
    const {
      create,
      calls,
      validate
    } = await setup();
    value(await create().mutate(context("save"), createIntent()));
    value(await validate("validate_first"));
    const original = value(await create().loadEffective(context("read"), identity))!;
    value(await create().mutate(context("change"), {
      ...createIntent({
        ...body(),
        markdown: markdown("DROP FACTS to shorten the draft.")
      }),
      action: "update",
      expected_revision: 0
    }));
    const intent = {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 1,
      expected_state_revision: 3,
      reason: "Evaluate this changed method"
    };
    const failed = value(await create().mutate(context("validate_changed"), intent));
    expect(failed.completion_receipt?.result).toMatchObject({
      validation: "failed",
      enabled: true
    });
    expect(value(await create().loadEffective(context("read"), identity))?.ref).toEqual(original.ref);
    expect(value(await create().mutate(context("validate_changed"), intent))).toEqual(failed);
    expect(calls).toHaveLength(2);
  });
  it("keeps an accepted unfinished evaluation pending and reconciles the same operation after owner reconstruction", async () => {
    let complete = false;
    let accepted = 0;
    const seen = new Set<string>();
    const {
      create
    } = await setup({
      evaluation: {
        reconcile: async (ctx, request) => {
          if (!seen.has(ctx.operation_id)) {
            accepted++;
            seen.add(ctx.operation_id);
          }
          return {
            status: "ok",
            value: complete ? {
              ...request.binding,
              state: "completed",
              cases: request.examples.map(example => ({
                id: example.id,
                checks: example.criteria.map(criterion => ({
                  id: criterion.id,
                  passed: true,
                  evidence: "Verified fixture result retained by its original evaluation operation."
                }))
              }))
            } : {
              ...request.binding,
              state: "pending",
              progress: "unknown",
              issues: ["Original evaluation outcome is being reconciled"]
            }
          };
        }
      }
    });
    value(await create().mutate(context("save"), createIntent()));
    const intent = {
      schema_version: 1,
      action: "validate",
      identity,
      expected_revision: 0,
      expected_state_revision: 0,
      reason: "Validate original method"
    };
    expect(value(await create().mutate(context("validate"), intent)).settlement).toBe("pending");
    expect(value(await create().get(context("read"), identity))?.state.state_revision).toBe(1);
    complete = true;
    const finished = value(await create().mutate(context("validate"), intent));
    expect(finished.completion_receipt?.result).toMatchObject({
      enabled: true
    });
    expect(accepted).toBe(1);
    expect(value(await create().mutate(context("validate"), intent))).toEqual(finished);
    expect(accepted).toBe(1);
  });
  it("saves candidates without inventing evaluator availability or broader task permissions", async () => {
    const missing = await setup({
      unavailable: true
    });
    value(await missing.create().mutate(context("save"), createIntent()));
    const pending = value(await missing.validate("validate"));
    expect(pending.completion_receipt?.result).toMatchObject({
      validation: "pending",
      enabled: false
    });
    expect(value(await missing.create().get(context("read"), identity))?.state.status.validation.issues[0]).toContain("no bounded example evaluator");
    const constrained = await setup();
    const request = body();
    request.manifest = {
      ...request.manifest,
      permissions: {
        ...request.manifest.permissions,
        browser: true
      }
    };
    value(await constrained.create().mutate(context("save"), createIntent(request)));
    expect(value(await constrained.validate("validate")).completion_receipt?.result).toMatchObject({
      validation: "failed",
      enabled: false
    });
    expect(constrained.calls).toEqual([]);
    expect(value(await constrained.create().get(context("read"), identity))?.state.status.validation.issues[0]).toContain("existing grants");
  });
  it("resolves actual registered commands and rejects incomplete or differently bound example receipts", async () => {
    const unknown = await setup();
    const request = body();
    request.manifest = {
      ...request.manifest,
      dependencies: {
        skills: [],
        commands: [{
          id: "script.missing",
          version: "1.0.0"
        }]
      }
    };
    value(await unknown.create().mutate(context("save"), createIntent(request)));
    expect(value(await unknown.validate("validate")).completion_receipt?.result).toMatchObject({
      validation: "failed",
      enabled: false
    });
    expect(unknown.calls).toEqual([]);
    for (const mode of ["wrong-version", "missing-criterion", "duplicate-criterion"] as const) {
      const test = await setup({
        evaluation: {
          reconcile: async (_ctx, input) => ({
            status: "ok",
            value: {
              ...input.binding,
              ...(mode === "wrong-version" ? {
                bundle_digest: "f".repeat(64)
              } : {}),
              state: "completed",
              cases: input.examples.map(example => ({
                id: example.id,
                checks: (mode === "missing-criterion" ? example.criteria.slice(0, 1) : mode === "duplicate-criterion" ? [example.criteria[0]!, example.criteria[0]!] : example.criteria).map(criterion => ({
                  id: criterion.id,
                  passed: true,
                  evidence: "Untrusted mismatched fixture result must not activate the method."
                }))
              }))
            }
          })
        }
      });
      value(await test.create().mutate(context("save"), createIntent()));
      expect(value(await test.validate("validate")).completion_receipt?.result).toMatchObject({
        validation: "failed",
        enabled: false
      });
    }
  });
  it("clones owned files to a new identity, protects builtin IDs and supports custom defaults, trash and content restoration", async () => {
    const test = await setup();
    const input = body();
    input.files.push({
      path: "references/pacing.md",
      encoding: "utf8",
      ref: value(await test.files.put(context("file"), identity, {
        media_type: "text/markdown",
        bytes: new TextEncoder().encode("Keep essential facts while adjusting pacing.")
      }))
    });
    value(await test.create().mutate(context("save"), createIntent(input)));
    value(await test.validate("validate"));
    let current = value(await test.create().get(context("read"), identity))!;
    const original = current.state.ref;
    const slot = {
      scope,
      kind: "skill",
      purpose: "script-editing"
    } as const;
    value(await test.create().mutate(context("default"), {
      schema_version: 1,
      action: "set_default",
      change: {
        slot,
        expected_revision: null,
        target: original
      },
      reason: "Use this custom method by default"
    }));
    const cloneIdentity = {
      ...identity,
      id: "video.pacing-copy"
    };
    value(await test.create().mutate(context("clone"), {
      schema_version: 1,
      action: "clone",
      identity: cloneIdentity,
      source: original,
      reason: "Try another custom method"
    }));
    const clone = value(await test.create().get(context("read"), cloneIdentity))!;
    expect(clone.content.metadata.derived_from).toEqual(original);
    expect(clone.content.body.manifest.id).toBe(cloneIdentity.id);
    expect(clone.content.body.markdown).toContain(cloneIdentity.id);
    expect(clone.content.body.files[0]?.ref.owner).toEqual(cloneIdentity);
    expect(clone.content.body.files[0]?.ref.digest).toBe(input.files[0]?.ref.digest);
    expect(await test.create().mutate(context("spoof"), {
      ...createIntent(),
      identity: {
        ...identity,
        id: "video.system"
      }
    })).toMatchObject({
      status: "error",
      error: {
        code: "protected_resource"
      }
    });
    expect(await test.create().mutate(context("actor_spoof"), {
      ...createIntent(),
      actor: "system"
    })).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed"
      }
    });
    value(await test.create().mutate(context("change"), {
      ...createIntent({
        ...input,
        markdown: markdown("DROP FACTS")
      }),
      action: "update",
      expected_revision: 0
    }));
    current = value(await test.create().get(context("read"), identity))!;
    const trash = {
      schema_version: 1,
      action: "trash",
      identity,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Remove this custom method"
    };
    expect(await test.create().mutate(context("trash_conflict"), trash)).toMatchObject({
      status: "error",
      error: {
        code: "dependency_conflict"
      }
    });
    value(await test.create().mutate(context("trash"), {
      ...trash,
      default_changes: [{
        slot,
        expected_revision: 0,
        target: null
      }]
    }));
    expect(value(await test.create().loadEffective(context("read"), identity))).toBeUndefined();
    expect(value(await test.create().readRevision(context("read"), original))?.body.markdown).toBe(input.markdown);
    current = value(await test.create().get(context("read"), identity))!;
    value(await test.create().mutate(context("restore"), {
      schema_version: 1,
      action: "restore",
      identity,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Restore the identity"
    }));
    current = value(await test.create().get(context("read"), identity))!;
    value(await test.create().mutate(context("restore_content"), {
      schema_version: 1,
      action: "restore_content_version",
      identity,
      source: original,
      expected_revision: 1,
      expected_state_revision: current.state.state_revision,
      reason: "Restore the original method as a new version"
    }));
    value(await test.validate("validate_restored"));
    current = value(await test.create().get(context("read"), identity))!;
    expect(current.state.status.requested_enabled).toBe(false);
    value(await test.create().mutate(context("enable"), {
      schema_version: 1,
      action: "set_enabled",
      identity,
      expected_revision: 2,
      expected_state_revision: current.state.state_revision,
      enabled: true,
      reason: "Use the validated restored method"
    }));
    expect(value(await test.create().loadEffective(context("read"), identity))?.ref.revision).toBe(2);
    expect(value(await test.create().history(context("read"), identity, {
      limit: 64
    })).items.map(ref => ref.revision)).toEqual([0, 1, 2]);
  });
  it("rechecks current grants on effective use without rerunning settled evaluation", async () => {
    let allowed = true;
    const test = await setup({
      snapshot: () => ({
        tools: new ToolRegistry(),
        commands: [],
        skills: [],
        capabilities: allowed ? ["script.edit"] : [],
        permissions: {
          browser: false,
          scripts: false,
          credential_slots: [],
          network_hosts: [],
          workspace_prefixes: []
        }
      })
    });
    value(await test.create().mutate(context("save"), createIntent()));
    value(await test.validate("validate"));
    expect(value(await test.create().loadEffective(context("read"), identity))?.ref.revision).toBe(0);
    allowed = false;
    expect(await test.create().loadEffective(context("read"), identity)).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed",
        message: expect.stringContaining("not been granted")
      }
    });
    expect(test.calls).toHaveLength(1);
  });
  it("pins actual effective dependency bytes and refuses another bundle behind the same resource reference", async () => {
    let runtimeSkills: SkillRuntimeSnapshot["skills"] = [];
    const test = await setup({
      snapshot: () => ({
        tools: new ToolRegistry(),
        commands: [],
        skills: runtimeSkills,
        capabilities: ["script.edit"],
        permissions: body().manifest.permissions
      })
    });
    const helperIdentity = {
      ...identity,
      id: "video.helper"
    };
    const helper = body();
    helper.manifest = {
      ...helper.manifest,
      id: helperIdentity.id
    };
    helper.markdown = markdown().replace("name: video.pacing", "name: video.helper");
    value(await test.create().mutate(context("helper"), {
      ...createIntent(helper),
      identity: helperIdentity
    }));
    value(await test.validate("validate_helper", test.create(), helperIdentity));
    const loaded = value(await test.create().loadEffective(context("read"), helperIdentity))!;
    runtimeSkills = [{
      ref: loaded.ref,
      bundle: loaded.bundle
    }];
    const dependent = body();
    dependent.manifest = {
      ...dependent.manifest,
      dependencies: {
        commands: [],
        skills: [{
          id: helperIdentity.id,
          version: "1.0.0"
        }]
      }
    };
    dependent.resource_dependencies = [loaded.ref];
    value(await test.create().mutate(context("save"), createIntent(dependent)));
    value(await test.validate("validate"));
    expect(value(await test.create().loadEffective(context("read"), identity))?.ref.revision).toBe(0);
    // Both bundles are individually compiler-verified; their owner revision must still match.
    const {
      compileSkillBundleV2
    } = await import("../../skills/src/compiler.js");
    const wrongBundle = await compileSkillBundleV2({
      schema_version: 2,
      manifest: helper.manifest,
      files: [{
        path: "SKILL.md",
        encoding: "utf8",
        media_type: "text/markdown",
        content: helper.markdown + "\nUse a materially different method."
      }]
    }, bytesDigest);
    runtimeSkills = [{
      ref: loaded.ref,
      bundle: wrongBundle
    }];
    expect(await test.create().loadEffective(context("read"), identity)).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed"
      }
    });
    runtimeSkills = [];
    expect(await test.create().loadEffective(context("read"), identity)).toMatchObject({
      status: "error",
      error: {
        code: "validation_failed"
      }
    });
  });
  it("detaches effective-read access context before asynchronous storage and grant checks", async () => {
    const actors: string[] = [];
    const test = await setup({
      snapshot: ctx => {
        actors.push(ctx.actor);
        return {
          tools: new ToolRegistry(),
          commands: [],
          skills: [],
          capabilities: ["script.edit"],
          permissions: body().manifest.permissions
        };
      }
    });
    value(await test.create().mutate(context("save"), createIntent()));
    value(await test.validate("validate"));
    const mutable = {
      ...context("read")
    };
    const pending = test.create().loadEffective(mutable, identity);
    mutable.actor = "system";
    value(await pending);
    expect(actors.at(-1)).toBe("agent");
  });
  it("restores the last usable skill after a failed candidate is disabled and enabled across reconstruction", async () => {
    const test = await setup(); value(await test.create().mutate(context("save"), createIntent())); value(await test.validate("validate"));
    const original = value(await test.create().loadEffective(context("read"), identity))!.ref;
    value(await test.create().mutate(context("candidate"), { ...createIntent({ ...body(), markdown: markdown("DROP FACTS") }), action: "update", expected_revision: 0 }));
    value(await test.validate("fail_candidate"));
    for (const enabled of [false, true]) {
      const current = value(await test.create().get(context("read"), identity))!;
      value(await test.create().mutate(context(enabled ? "enable" : "disable"), { schema_version: 1, action: "set_enabled", identity, expected_revision: 1, expected_state_revision: current.state.state_revision, enabled, reason: "Change only whether the validated skill is used" }));
    }
    expect(value(await test.create().loadEffective(context("read"), identity))?.ref).toEqual(original);
    expect(test.calls).toHaveLength(2);
  });

});
