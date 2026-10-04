import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ResourceIdentity } from "@onepix/domain";
type ResourceKind = ResourceIdentity["kind"];
import type { ResourceMutationContext, ResourceResult, TypedResourceOwner, TypedResourceOwnerDependencies } from "@onepix/application";
import { ToolRegistry } from "../../tools/src/registry.js";
import { FileResourceOwnerRepository } from "../../persistence/src/resource-owner-store.js";
import { FileResourceIntentAdmissionStore } from "../../persistence/src/resource-admission-store.js";
import { FileResourceAttachmentStore } from "../../persistence/src/resource-attachment-store.js";
import { FileKnowledgeProjectionStore } from "../../persistence/src/knowledge-projection-store.js";
import { canonicalAgentJson } from "../../persistence/src/agent-record-file.js";
import { MemoryResourceOwner, memoryResourceBodySchema } from "../src/memory-owner.js";
import { KnowledgeResourceOwner, knowledgeResourceBodySchema } from "../src/knowledge-owner.js";
import { SkillResourceOwner, skillResourceBodySchema, type SkillResourceBody } from "../src/skill-owner.js";
import { systemResource } from "./resource-owner-fixture.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, {
    recursive: true,
    force: true
  })));
});
function value<T>(result: ResourceResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result.error));
  return result.value;
}
const projectScope = {
  kind: "project",
  project_id: `project_${"a".repeat(26)}`
} as const;
const context = (id: string): ResourceMutationContext => ({
  actor: "agent",
  task_scope: projectScope,
  allow_global: true,
  operation_id: `resource_operation_${id}`,
  timestamp: "2026-09-07T01:00:00Z"
});
async function check<T>(kind: ResourceKind, codec: z.ZodType<T>, input: T, make: (dependencies: TypedResourceOwnerDependencies<T>, root: string) => TypedResourceOwner<T>) {
  const root = await mkdtemp(join(tmpdir(), "onepix-builtin-owners-"));
  roots.push(root);
  const systemId = `${kind}.system`;
  const system = systemResource(kind, systemId, input);
  const original = structuredClone(system);
  const isSystemId = (ownerKind: ResourceKind, id: string) => ownerKind === kind && id === systemId;
  const owner = () => make({
    repository: new FileResourceOwnerRepository({
      root,
      kind,
      body: codec,
      isSystemId,
      readSystem: async () => system
    }),
    admissions: new FileResourceIntentAdmissionStore({
      root,
      kind,
      body: codec,
      isSystemId
    }),
    isSystemId,
    digests: {
      digest: async entry => createHash("sha256").update(canonicalAgentJson(entry)).digest("hex")
    }
  }, root);
  const identity = {
    kind,
    id: systemId,
    scope: projectScope
  };
  expect(await owner().mutate(context("spoof"), {
    schema_version: 1,
    action: "create",
    identity,
    fields: {
      name: "Shadow",
      summary: "Try a project alias",
      applicability: original.content.metadata.applicability
    },
    body: input,
    reason: "Try a project alias"
  })).toMatchObject({
    status: "error",
    error: {
      code: "protected_resource"
    }
  });
  const custom = {
    ...identity,
    id: `${kind}.custom`
  };
  const intent = {
    schema_version: 1,
    action: "clone",
    identity: custom,
    source: system.content.metadata.ref,
    reason: "Customize a packaged resource in this project"
  };
  const saved = value(await owner().mutate(context("clone"), intent));
  let current = value(await owner().get(context("read"), custom))!;
  expect(current.content.metadata.derived_from).toEqual(system.content.metadata.ref);
  expect(current.content.metadata.origin).toBe("agent");
  value(await owner().mutate(context("trash"), {
    schema_version: 1,
    action: "trash",
    identity: custom,
    expected_revision: 0,
    expected_state_revision: 0,
    reason: "Trash the custom clone only"
  }));
  expect(value(await owner().mutate(context("clone"), intent))).toEqual(saved);
  current = value(await owner().get(context("read"), custom))!;
  value(await owner().mutate(context("restore"), {
    schema_version: 1,
    action: "restore",
    identity: custom,
    expected_revision: 0,
    expected_state_revision: current.state.state_revision,
    reason: "Restore the custom identity"
  }));
  expect(value(await owner().readRevision(context("read"), system.content.metadata.ref))).toEqual(original.content);
  expect(system).toEqual(original);
}
describe("builtin source isolation for typed library owners", () => {
  it("clones a builtin memory into a mutable project resource", async () => {
    await check("memory", memoryResourceBodySchema, {
      schema_version: 1,
      preference_key: "narration.pace",
      content: "Keep the narration concise",
      basis: "inferred",
      evidence: [{
        kind: "inference",
        rationale: "Packaged guidance"
      }],
      merged_sources: []
    }, dependencies => new MemoryResourceOwner({
      ...dependencies,
      evidence: {
        resolve: async () => undefined
      }
    }));
  });
  it("clones a builtin knowledge collection while preserving the original", async () => {
    await check("knowledge", knowledgeResourceBodySchema, {
      schema_version: 1,
      subtype: "collection",
      description: "Cinema notes"
    }, (dependencies, root) => {
      const files = new FileResourceAttachmentStore({
        root,
        isSystemId: dependencies.isSystemId
      });
      return new KnowledgeResourceOwner({
        ...dependencies,
        files,
        projections: new FileKnowledgeProjectionStore({
          root,
          files
        })
      });
    });
  });
  it("rewrites cloned Skill Bundle V2 identity without shadowing packaged methods", async () => {
    const input: SkillResourceBody = {
      schema_version: 1,
      manifest: {
        schema_version: 2,
        id: "skill.system",
        version: "1.0.0",
        description: "Narration method",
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
          max_turns: 3,
          max_retries: 0,
          completion_artifact_kinds: ["script"]
        }
      },
      markdown: "---\nname: skill.system\ndescription: Narration method\n---\nPreserve facts when revising the script.",
      files: [],
      resource_dependencies: [],
      examples: [{
        id: "preserve-facts",
        input: "Revise a factual draft.",
        criteria: [{
          id: "facts",
          instruction: "All original facts remain present."
        }]
      }]
    };
    await check("skill", skillResourceBodySchema, input, (dependencies, root) => new SkillResourceOwner({
      ...dependencies,
      files: new FileResourceAttachmentStore({
        root,
        isSystemId: dependencies.isSystemId
      }),
      bytesDigest: {
        digest: async bytes => createHash("sha256").update(bytes).digest("hex")
      },
      runtime: {
        snapshot: async () => ({
          tools: new ToolRegistry(),
          commands: [],
          skills: [],
          capabilities: ["script.edit"],
          permissions: input.manifest.permissions
        })
      }
    }));
  });
});
