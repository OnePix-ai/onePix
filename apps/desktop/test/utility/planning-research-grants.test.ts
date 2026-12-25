import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { agentPlanRequestV2Schema } from "@onepix/agent-contracts";
import { compileSkillBundleV2 } from "@onepix/skills";
import { TaskBoundSkillRuntime } from "@onepix/library-management";
import { DesktopPlanningResearchPort } from "../../src/utility/agent/planning-research.js";

test("actual planning research registry capture admits a public method but supplies no connector credential permissions", async () => {
  const unexpected = async (): Promise<never> => { throw Error("No network/model effect authorized by this pure contract test"); };
  const research = new DesktopPlanningResearchPort({
    browser: { open: unexpected, read: unexpected, find: unexpected, follow: unexpected, close: unexpected },
    search: { search: unexpected },
  });
  expect(research.capture).toBeTypeOf("function");
  const request = agentPlanRequestV2Schema.parse({
    schema_version: 2, agent_session_id: `agt_${"a".repeat(32)}`, goal: "Research current public facts",
    budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 1000, max_tool_calls: 2 },
    capability_requirements: [], constraints: {}, context_scopes: [],
    pipeline: { id: "standard", version: "1.0.0" }, prompt_version: "1.0.0", skill_set_version: "1.0.0",
    target_artifacts: [{ kind: "video", path: "agent/result.mp4" }],
  });
  let active = true;
  const lease = {
    assertActive: () => { if (!active) throw Error("agent_provider_snapshot_released"); },
    researchDecisions: () => ({ decide: unexpected }),
  };
  const capture = research.capture(request, ["exa"], lease, { kind: "global" }, async () => undefined)!;
  const access = { actor: "agent" as const, task_scope: { kind: "global" as const }, allow_global: true };
  expect(research.currentPolicy(request)).toEqual({ policy_digest: capture.policy_digest, commands: capture.commands.snapshot().map(({ id, version }) => ({ id, version })) });
  const grants = await capture.grants(access);
  expect(grants.permissions).toEqual({ browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] });
  expect(grants.commands).toEqual(capture.commands.snapshot().map(({ id, version }) => ({ id, version })));
  const bytesDigest = { digest: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex") };
  const manifest = {
    schema_version: 2 as const, id: "public-method", version: "1.0.0", description: "Public research method",
    capabilities: ["research.web"], dependencies: { commands: [{ id: "web.search", version: "1.0.0" }], skills: [] },
    permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] },
    effect_requirements: { schema_version: 1 as const, research: { network: { kind: "public_only" as const }, actions: ["web.search" as const] } },
    execution: { worker_role: "research", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["research-dossier"] },
  };
  const compile = (permissions: { browser: boolean; scripts: boolean; credential_slots: string[]; network_hosts: string[]; workspace_prefixes: string[] } = manifest.permissions) => compileSkillBundleV2({
    schema_version: 2,
    manifest: { ...manifest, permissions },
    files: [{ path: "SKILL.md", encoding: "utf8", media_type: "text/markdown", content: "---\nname: public-method\ndescription: Public research method\n---\nCite admitted public sources." }],
  }, bytesDigest);
  let bundle = await compile();
  const ref = { kind: "skill" as const, id: manifest.id, scope: access.task_scope, revision: 1, digest: "b".repeat(64) };
  let afterRead = () => undefined;
  const runtime = new TaskBoundSkillRuntime({
    bytesDigest, resolveGrants: capture.grants,
    sources: { readEffectiveSource: async () => {
      afterRead();
      return { status: "ok", value: { ref, resource_dependencies: [], bundle } };
    } },
  });
  const snapshot = await runtime.snapshot(access, [ref]);
  expect(snapshot.tools).toBe(grants.tools);
  expect(snapshot.skills[0]?.ref).toEqual(ref);
  bundle = await compile({ ...manifest.permissions, credential_slots: ["exa.api-key"], network_hosts: ["api.exa.ai"] });
  await expect(runtime.snapshot(access, [ref])).rejects.toThrow(/permissions/);
  bundle = await compile();
  afterRead = () => { active = false; };
  await expect(runtime.snapshot(access, [ref])).rejects.toThrow("agent_provider_snapshot_released");
  expect(research.capture(request, [], lease, { kind: "global" }, async () => undefined)).toBeUndefined();
});

test("the secondary planner honors current creation grants and cannot bypass cumulative research limits", async () => {
 const {freezeResearchAuthorization}=await import("@onepix/contracts/settings");
 const {planningResearchConnectors,restrictPlanningTools}=await import("../../src/utility/agent/planning-research.js");
 const full=freezeResearchAuthorization({},["exa"])!;
 expect(planningResearchConnectors(full,{},"找资料")).toEqual(["exa"]);
 const earlier={...full,allowed_actions:full.allowed_actions.filter(id=>id!=="web.fetch")};
 expect(planningResearchConnectors(earlier,{},"找资料")).toEqual(["exa"]);
 expect(planningResearchConnectors({...full,allowed_actions:["web.fetch"],connectors:[]},{},"找资料")).toEqual([]);
 expect(planningResearchConnectors(undefined,{},"找资料")).toEqual([]);
 expect(planningResearchConnectors(full,{},"不要联网")).toEqual([]);
 expect(planningResearchConnectors(full,{research:{scope:"search"}},"找资料")).toEqual([]);
 expect(planningResearchConnectors(full,{research:{scope:"off"}},"找资料")).toEqual([]);
 expect(planningResearchConnectors({...full,budget:{...full.budget,max_network_requests:1}},{},"找资料")).toEqual([]);
 expect(planningResearchConnectors(full,{research:{scope:"browser",budget:{...full.budget,max_operations:2}}},"找资料")).toEqual([]);
 const tools={tools:["web_search" as const,"web_extractor" as const,"code_interpreter" as const],max_calls:3};
 expect(restrictPlanningTools(tools,[])).toEqual({tools:["code_interpreter"],max_calls:3});
 expect(restrictPlanningTools({tools:["web_search"],max_calls:3},[])).toBeUndefined();
 expect(restrictPlanningTools(tools,undefined)).toEqual(tools);
});
