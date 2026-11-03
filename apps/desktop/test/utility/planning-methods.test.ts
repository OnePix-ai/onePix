import { resolve, join } from "node:path";
import { expect, test } from "vitest";
import { unwrapResource, canonicalCreationValue } from "@onepix/application";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";
import { SkillResourceOwner } from "@onepix/library-management";
import { agentPlanRequestV2Schema } from "@onepix/agent-contracts";
import { DesktopPlanningResearchPort } from "../../src/utility/agent/planning-research.js";
import * as methods from "../../src/utility/resources/planning-methods.js";
test("actual protected packaged primary supplies declarative policy without an invocation grant", async () => {
  const evidence = await installCleanupNativeEvidence("planning-methods");
  await runCleanupOwnerOperation(evidence, async () => {
    try {
      const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,
        root: join(evidence.path, "store"),
        resourcesRoot: resolve("resources"),
        policyKeys: {
          knowledge: "1".repeat(64),
          style: "2".repeat(64),
          skill: "3".repeat(64)
        }
      });
      const access = {
        actor: "agent" as const,
        task_scope: {
          kind: "global" as const
        },
        allow_global: true
      };
      const identity = {
        kind: "skill" as const,
        id: "script-to-video",
        scope: access.task_scope
      };
      const before = unwrapResource(await host.repositories.skill.get(access, identity))!;
      expect(before.state.status.effective_ref).toEqual(before.content.metadata.ref);
      await expect(methods.loadPlanningMethods({
        host,
        access,
        selected: [{
          id: "batch",
          version: "1.0.0"
        }],
        primary: [{
          id: "batch",
          version: "1.0.0"
        }],
        pipeline: {
          id: "asset-based",
          version: "1.0.0"
        },
        registered_tools: ["media.process", "media.render", "speech.synthesize"].map(id => ({
          id,
          version: "1.0.0"
        })),
        check: async () => undefined
      })).rejects.toThrow("planning_primary_policy_conflict");
      const result = await methods.loadPlanningMethods({
        host,
        access,
        selected: [{
          id: "script-to-video",
          version: "1.0.0"
        }, {
          id: "exa-search-connector",
          version: "1.0.0"
        }],
        primary: [{
          id: "script-to-video",
          version: "1.0.0"
        }],
        pipeline: {
          id: "standard",
          version: "1.0.0"
        },
        registered_tools: ["media.process", "media.render", "speech.synthesize"].map(id => ({
          id,
          version: "1.0.0"
        })),
        check: async () => undefined
      });
      expect(result.metadata[0]).toMatchObject({
        id: identity.id,
        allowed_tools: expect.arrayContaining([{
          id: "media.render",
          version: "1.0.0"
        }])
      });
      expect(result.metadata[0]?.execution).toBeUndefined();
      expect(result.projections[0]).toMatchObject({
        ref: before.content.metadata.ref,
        role: "primary_policy",
        original_planning_eligibility: {
          state: "deferred",
          reason: "source_readiness_deferred"
        }
      });
      expect(result.projections[0]?.owner).toBeUndefined();
      expect(result.projections[1]).toMatchObject({
        ref: {
          id: "exa-search-connector"
        },
        original_planning_eligibility: {
          state: "deferred",
          reason: "unsupported_permissions"
        }
      });
      expect(result.metadata[1]?.execution).toBeUndefined();
      await result.recheck();
      expect(canonicalCreationValue(unwrapResource(await host.repositories.skill.get(access, identity)))).toBe(canonicalCreationValue(before));
    } finally {
      /* The enclosing owner fence performs the final original-child drain. */
    }
  }, {
    deadline_ms: 180_000
  });
}, 120_000);
test("actual effective public method uses original registry grants while a released owner cannot be usable", async () => {
  const evidence = await installCleanupNativeEvidence("planning-method-original-grants");
  await runCleanupOwnerOperation(evidence, async () => {
    try {
      const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,
        root: join(evidence.path, "store"),
        resourcesRoot: resolve("resources"),
        policyKeys: {
          knowledge: "1".repeat(64),
          style: "2".repeat(64),
          skill: "3".repeat(64)
        }
      });
      const access = {
        actor: "agent" as const,
        task_scope: {
          kind: "global" as const
        },
        allow_global: true
      };
      const unexpected = async (): Promise<never> => {
        throw Error("No research/model effect in controlled owner fixture");
      };
      const request = agentPlanRequestV2Schema.parse({
        schema_version: 2,
        agent_session_id: `agt_${"a".repeat(32)}`,
        goal: "Research public facts",
        budget: {
          max_approval_points: 0,
          max_cost_microunits: 0,
          max_time_ms: 1000,
          max_tool_calls: 2
        },
        capability_requirements: [],
        constraints: {},
        context_scopes: [],
        pipeline: {
          id: "standard",
          version: "1.0.0"
        },
        prompt_version: "1.0.0",
        skill_set_version: "1.0.0",
        target_artifacts: [{
          kind: "video",
          path: "agent/result.mp4"
        }]
      });
      let active = true;
      const lease = {
        assertActive: () => {
          if (!active) throw Error("agent_provider_snapshot_released");
        },
        researchDecisions: () => ({
          decide: unexpected
        })
      };
      const research = new DesktopPlanningResearchPort({
        browser: {
          open: unexpected,
          read: unexpected,
          find: unexpected,
          follow: unexpected,
          close: unexpected
        },
        search: {
          search: unexpected
        }
      });
      const capture = research.capture(request, ["exa"], lease, access.task_scope, async () => undefined)!;
      const grants = await capture.grants(access);
      const owner = new SkillResourceOwner({
        ...host.ownerDependencies.skill,
        files: host.files,
        bytesDigest: host.bytesDigest,
        runtime: {
          snapshot: async () => ({
            ...grants,
            skills: []
          })
        },
        evaluation: {
          reconcile: async (_context, evaluation) => ({
            status: "ok",
            value: {
              ...evaluation.binding,
              state: "completed",
              cases: evaluation.examples.map(example => ({
                id: example.id,
                checks: example.criteria.map(criterion => ({
                  id: criterion.id,
                  passed: true,
                  evidence: "Controlled original text example judgment"
                }))
              }))
            }
          })
        }
      });
      const identity = {
        kind: "skill" as const,
        id: "actual-public-method",
        scope: access.task_scope
      };
      const body = {
        schema_version: 1 as const,
        manifest: {
          schema_version: 2 as const,
          id: identity.id,
          version: "1.0.0",
          description: "Public source method",
          capabilities: ["research.web"],
          dependencies: {
            commands: [{
              id: "web.search",
              version: "1.0.0"
            }],
            skills: []
          },
          permissions: grants.permissions,
          effect_requirements: {
            schema_version: 1 as const,
            research: {
              network: {
                kind: "public_only" as const
              },
              actions: ["web.search" as const]
            }
          },
          execution: {
            worker_role: "research",
            max_turns: 1,
            max_retries: 0,
            completion_artifact_kinds: ["research-dossier"]
          }
        },
        markdown: `---\nname: ${identity.id}\ndescription: Public source method\n---\nCite public sources.`,
        files: [],
        resource_dependencies: [],
        examples: [{
          id: "source",
          input: "Cite the retained source",
          execution: {
            kind: "text" as const
          },
          criteria: [{
            id: "citation",
            instruction: "Retain attribution"
          }]
        }]
      };
      unwrapResource(await owner.mutate({
        ...access,
        allow_global_write: true,
        operation_id: "resource_operation_method_create",
        timestamp: "2026-10-01T00:00:00Z"
      }, {
        schema_version: 1,
        action: "create",
        identity,
        fields: {
          name: identity.id,
          summary: "Actual owner method",
          applicability: {
            stages: [],
            tags: [],
            languages: [],
            condition: ""
          }
        },
        body,
        reason: "Fixture explicit human method creation"
      }));
      const unverified = unwrapResource(await owner.get(access, identity))!;
      unwrapResource(await owner.mutate({
        ...access,
        allow_global_write: true,
        operation_id: "resource_operation_method_validate",
        timestamp: "2026-10-01T00:00:00Z"
      }, {
        schema_version: 1,
        action: "validate",
        identity,
        expected_revision: unverified.state.ref.revision,
        expected_state_revision: unverified.state.state_revision,
        reason: "Fixture original readiness before planning"
      }));
      const ready = unwrapResource(await owner.get(access, identity))!;
      expect(ready.state.status.effective_ref).toEqual(ready.state.ref);
      const original = {
        agent_session_id: request.agent_session_id,
        request_digest: "a".repeat(64),
        authoritative_goal_digest: "b".repeat(64),
        budget_digest: "c".repeat(64),
        model_digest: "d".repeat(64),
        provider_snapshot_id: "fixture_original_snapshot",
        grant_digest: await host.digests.digest((({
          tools: _registry,
          ...data
        }) => data)(grants)),
        research: {
          policy_digest: capture.policy_digest,
          commands: [...grants.commands]
        }
      };
      const input = {
        host,
        access,
        selected: [{
          id: identity.id,
          version: "1.0.0"
        }],
        selected_refs: [ready.state.ref],
        primary: [],
        pipeline: request.pipeline,
        registered_tools: [],
        check: async () => undefined,
        original_owner: {
          proof: original,
          grants: capture.grants
        }
      };
      const resolved = await methods.loadPlanningMethods(input);
      expect(resolved.projections[0]?.original_planning_eligibility).toEqual({
        state: "usable",
        reason: "eligible"
      });
      expect(resolved.metadata[0]?.execution?.allowed_commands).toEqual([{
        id: "web.search",
        version: "1.0.0"
      }]);
      expect(resolved.projections[0]?.owner?.research?.policy_digest).toBe(capture.policy_digest);
      const globalSlot = {
        scope: access.task_scope,
        kind: "skill" as const,
        purpose: "creation"
      };
      unwrapResource(await owner.mutate({
        ...access,
        allow_global_write: true,
        operation_id: "resource_operation_method_global_default",
        timestamp: "2026-10-01T00:00:00Z"
      }, {
        schema_version: 1,
        action: "set_default",
        change: {
          slot: globalSlot,
          expected_revision: null,
          target: ready.state.ref
        },
        reason: "Choose the genuine ready global method"
      }));
      const projectScope = {
        kind: "project" as const,
        project_id: `project_${"b".repeat(26)}`
      };
      const projectAccess = {
        ...access,
        task_scope: projectScope
      };
      const defaultInput = {
        host,
        access: projectAccess,
        selected: [],
        primary: [],
        pipeline: request.pipeline,
        registered_tools: [],
        check: async () => undefined
      };
      const fallback = await methods.loadPlanningMethods(defaultInput);
      expect(fallback.skill_selection.choices[0]?.observation.observations).toHaveLength(2);
      expect(fallback.projections[0]?.ref).toEqual(ready.state.ref);
      unwrapResource(await owner.mutate({
        ...projectAccess,
        operation_id: "resource_operation_method_project_null",
        timestamp: "2026-10-01T00:00:00Z"
      }, {
        schema_version: 1,
        action: "set_default",
        change: {
          slot: {
            scope: projectScope,
            kind: "skill",
            purpose: "creation"
          },
          expected_revision: null,
          target: null
        },
        reason: "Explicit project suppression"
      }));
      await expect(fallback.recheck()).rejects.toThrow("Resource default changed");
      const suppressed = await methods.loadPlanningMethods(defaultInput);
      expect(suppressed.projections).toEqual([]);
      expect(suppressed.skill_selection.choices[0]?.observation).toMatchObject({
        automatic_context_suppressed: true,
        observations: [{
          binding: {
            target: null
          }
        }]
      });
      const currentSuppressed = await methods.loadPlanningMethods({
        ...defaultInput,
        selected: [{
          id: identity.id,
          version: "1.0.0"
        }],
        retained: {
          projections: suppressed.projections,
          skill_selection: suppressed.skill_selection,
          verifyOwner: async () => undefined
        }
      });
      expect(currentSuppressed.projections).toEqual([]);
      await currentSuppressed.recheck();
      active = false;
      await expect(resolved.recheckSources()).resolves.toBeUndefined();
      await expect(resolved.recheck()).rejects.toThrow("agent_provider_snapshot_released");
    } finally {/* The enclosing owner fence performs the final original-child drain. */}
  }, {
    deadline_ms: 180_000
  });
}, 120_000);
test("exact toolbar method uses project revision before readiness without replacing it with global identity", async () => {
  const evidence = await installCleanupNativeEvidence("planning-method-exact-selection");
  await runCleanupOwnerOperation(evidence, async () => {
    try {
      const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,
        root: join(evidence.path, "store"),
        resourcesRoot: resolve("resources"),
        policyKeys: {
          knowledge: "1".repeat(64),
          style: "2".repeat(64),
          skill: "3".repeat(64)
        }
      });
      const scope = {
        kind: "project" as const,
        project_id: `project_${"a".repeat(26)}`
      };
      const access = {
        actor: "agent" as const,
        task_scope: scope,
        allow_global: true
      };
      const owner = new SkillResourceOwner({
        ...host.ownerDependencies.skill,
        files: host.files,
        bytesDigest: host.bytesDigest,
        runtime: {
          snapshot: async () => {
            throw Error("No planning effect or grant");
          }
        }
      });
      const identity = {
        kind: "skill" as const,
        id: "toolbar-project-method",
        scope
      };
      const body = {
        schema_version: 1 as const,
        manifest: {
          schema_version: 2 as const,
          id: identity.id,
          version: "2.0.0",
          description: "Project method",
          capabilities: ["text"],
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
            worker_role: "planner",
            max_turns: 1,
            max_retries: 0,
            completion_artifact_kinds: ["plan"]
          }
        },
        markdown: `---\nname: ${identity.id}\ndescription: Project method\n---\nUse project narration.`,
        files: [],
        resource_dependencies: [],
        examples: [{
          id: "retain",
          input: "Narrate amber",
          execution: {
            kind: "text" as const
          },
          criteria: [{
            id: "retain",
            instruction: "Keep amber"
          }]
        }]
      };
      unwrapResource(await owner.mutate({
        ...access,
        operation_id: "resource_operation_toolbar_create",
        timestamp: "2026-10-01T00:00:00Z"
      }, {
        schema_version: 1,
        action: "create",
        identity,
        fields: {
          name: identity.id,
          summary: "Explicit project method",
          applicability: {
            stages: [],
            tags: [],
            languages: [],
            condition: ""
          }
        },
        body,
        reason: "Explicit test source creation"
      }));
      const actual = unwrapResource(await owner.get(access, identity))!;
      expect(actual.state.status.effective_ref).toBeNull();
      const result = await methods.loadPlanningMethods({
        host,
        access,
        selected: [{
          id: "script-to-video",
          version: "1.0.0"
        }],
        selected_refs: [actual.state.ref],
        primary: [{
          id: "script-to-video",
          version: "1.0.0"
        }],
        pipeline: {
          id: "standard",
          version: "1.0.0"
        },
        registered_tools: ["media.process", "media.render", "speech.synthesize"].map(id => ({
          id,
          version: "1.0.0"
        })),
        check: async () => undefined
      });
      expect(result.projections.find(item => item.ref.id === identity.id)).toMatchObject({
        ref: actual.state.ref,
        original_planning_eligibility: {
          state: "deferred",
          reason: "source_readiness_deferred"
        }
      });
      expect(result.metadata.find(item => item.id === identity.id)?.instructions).toContain("Use project narration.");
      expect(result.skill_selection.choices[0]?.observation.selection?.ref).toEqual(actual.state.ref);
      await result.recheck();
    } finally {
      /* The enclosing owner fence performs the final original-child drain. */
    }
  }, {
    deadline_ms: 180_000
  });
}, 120_000);
