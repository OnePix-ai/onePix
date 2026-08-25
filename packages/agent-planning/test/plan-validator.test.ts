import {
  agentContextV2Schema,
  agentPlanRequestV2Schema,
  agentToolMetadataSchema,
  type AgentCapabilityCatalogV1,
} from "@onepix/agent-contracts";
import { createStandardInput } from "@onepix/application";
import { templateBundleRefSchema } from "@onepix/domain";
import { InMemoryMemoryStore } from "@onepix/memory";
import {
  ContextAssembler,
  PlanValidator,
  canonicalSha256,
} from "@onepix/agent-planning";
import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
  sha256Utf8,
} from "@onepix/retrieval";
import { SkillRegistry } from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { createAgentCreationReviewedDataset } from "./fixtures/agent-creation-cases.js";

const modelDigest = "e".repeat(64);
const promptDigest = "f".repeat(64);
const sessionId = `agt_${"3".repeat(32)}`;
const pipeline = { id: "standard", version: "1.0.0" } as const;
const primarySkill = { id: "script-to-video", version: "1.0.0" } as const;
const secondarySkill = { id: "analysis-only", version: "1.0.0" } as const;
const targetArtifact = {
  kind: "video",
  path: "agent/agt_33333333333333333333333333333333/output.mp4",
} as const;
const productionProfile = "provider_profile_01j00000000000000000000000";
const stagingProfile = "provider_profile_01j00000000000000000000001";
const exactSelection = {
  model_id: "omni-model",
  profile_id: productionProfile,
  provider_id: "reviewed-provider",
} as const;
const capabilityCatalog = [
  {
    alias: "Production",
    capabilities: ["image", "speech", "text", "video", "vision"],
    model_display_name: "Omni model",
    model_id: "omni-model",
    profile_id: productionProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
  },
  {
    alias: "Staging",
    capabilities: ["image"],
    model_display_name: "Omni model",
    model_id: "omni-model",
    profile_id: stagingProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
  },
  {
    alias: "Production",
    capabilities: ["speech"],
    model_display_name: "Omni model",
    model_id: "omni-model",
    profile_id: productionProfile,
    provider_display_name: "Reviewed provider",
    provider_id: "reviewed-provider",
    workflow: { display_name: "Reviewed Speech", workflow_id: "speech-reviewed" },
  },
] as const;

const budget = {
  max_approval_points: 1,
  max_cost_microunits: 25_000,
  max_time_ms: 60_000,
  max_tool_calls: 2,
} as const;

const request = agentPlanRequestV2Schema.parse({
  agent_session_id: sessionId,
  budget,
  capability_requirements: ["video-generation"],
  constraints: { aspect_ratio: "9:16", language: "en" },
  context_scopes: [{ id: "launch", kind: "project" }],
  goal: "Create a concise launch video from the approved brief.",
  pipeline,
  prompt_version: "1.0.0",
  resolved_model_policy: {
    execution: {},
    planning: exactSelection,
    schema_version: 1,
  },
  schema_version: 2,
  skill_set_version: "1.0.0",
  target_artifacts: [targetArtifact],
});

const template = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.1080x1920.agent-validation",
  version: "1.0.0",
});

const standardInput = createStandardInput({
  mode: "fixed",
  schema_version: 2,
  speech: {
    mode: "direct",
    selection: exactSelection,
    speed: 1,
    voice_id: "voice-reviewed",
  },
  text: "Launch the approved product in one concise scene.",
  text_selection: exactSelection,
  visual: exactSelection,
}, { defaultTemplate: template });

function definition(
  id: string,
  policy: Pick<ToolDefinition<{ value: string }, { value: string }>, "approval" | "idempotency" | "sideEffect">,
): ToolDefinition<{ value: string }, { value: string }> {
  return {
    ...policy,
    async execute(input) {
      return input;
    },
    id,
    inputSchema: z.object({ value: z.string() }).strict(),
    outputSchema: z.object({ value: z.string() }).strict(),
    version: "1.0.0",
  };
}

const definitions = [
  definition("content.generate", { approval: "never", idempotency: "safe", sideEffect: "none" }),
  definition("video.render", { approval: "conditional", idempotency: "keyed", sideEffect: "local-write" }),
  definition("metadata.read", { approval: "never", idempotency: "safe", sideEffect: "none" }),
] as const;

function metadata(
  id: string,
  policy: Pick<(typeof definitions)[number], "approval" | "idempotency" | "sideEffect">,
  stages: readonly ["generate_content" | "finalize"],
) {
  return agentToolMetadataSchema.parse({
    approval: policy.approval,
    description: `Reviewed metadata for ${id}.`,
    id,
    idempotency: policy.idempotency,
    input_schema_digest: "a".repeat(64),
    output_schema_digest: "b".repeat(64),
    side_effect: policy.sideEffect,
    stages,
    version: "1.0.0",
  });
}

const toolMetadata = [
  metadata("content.generate", definitions[0], ["generate_content"]),
  metadata("video.render", definitions[1], ["finalize"]),
  metadata("metadata.read", definitions[2], ["generate_content"]),
];

const objectSchema = {
  additionalProperties: false,
  properties: {},
  type: "object",
} as const;

const skillManifests = [
  {
    allowed_tools: [
      { id: "content.generate", version: "1.0.0" },
      { id: "video.render", version: "1.0.0" },
    ],
    execution: {
      allowed_commands: [
        { id: "content.generate", version: "1.0.0" },
        { id: "video.render", version: "1.0.0" },
      ],
      completion_artifact_kinds: ["video"],
      max_retries: 1,
      max_turns: 4,
      worker_role: "script-to-video-worker",
    },
    id: primarySkill.id,
    input_schema: objectSchema,
    instructions: "Plan one standard video and require approval before local rendering.",
    output_schema: objectSchema,
    retrieval_scopes: ["project"],
    schema_version: 1,
    version: primarySkill.version,
  },
  {
    allowed_tools: [{ id: "metadata.read", version: "1.0.0" }],
    execution: {
      allowed_commands: [{ id: "metadata.read", version: "1.0.0" }],
      completion_artifact_kinds: ["metadata"],
      max_retries: 1,
      max_turns: 4,
      worker_role: "analysis-worker",
    },
    id: secondarySkill.id,
    input_schema: objectSchema,
    instructions: "Read reviewed metadata without producing artifacts.",
    output_schema: objectSchema,
    retrieval_scopes: ["project"],
    schema_version: 1,
    version: secondarySkill.version,
  },
] as const;

const plan = {
  approval_points: [
    {
      checkpoint_id: "review-render",
      description: "Approve the local render request.",
      stage: "finalize",
    },
  ],
  budget,
  capability_requirements: ["video-generation"],
  constraints: request.constraints,
  estimates: {
    approval_points: 1,
    cost_microunits: 10_000,
    time_ms: 30_000,
    tool_calls: 2,
  },
  max_steps: 2,
  pipeline,
  schema_version: 1,
  steps: [
    {
      description: "Generate the approved content.",
      id: "generate-content",
      stage: "generate_content",
      tools: [{ id: "content.generate", version: "1.0.0" }],
      version: "1.0.0",
    },
    {
      description: "Render the approved video.",
      id: "render-video",
      stage: "finalize",
      tools: [{ id: "video.render", version: "1.0.0" }],
      version: "1.0.0",
    },
  ],
  target_artifacts: [targetArtifact],
} as const;

async function fixture(catalog: AgentCapabilityCatalogV1 = capabilityCatalog) {
  const tools = new ToolRegistry(definitions);
  const skills = new SkillRegistry(tools, skillManifests);
  const memory = new InMemoryMemoryStore();
  const documents = new InMemoryDocumentStore();
  const content = "The approved launch brief requires concise language.";
  await documents.put({
    content,
    content_sha256: await sha256Utf8(content),
    id: "launch-brief",
    schema_version: 1,
    scope: "project:launch",
  });
  const assembled = await new ContextAssembler({
    documents,
    memory,
    retriever: new DeterministicTokenRetriever(documents),
    skills,
    tools,
  }).assemble({
    available_pipelines: [pipeline],
    capability_catalog: catalog,
    max_context_bytes: 512 * 1_024,
    prompt_digest: promptDigest,
    request,
    selected_skills: [primarySkill, secondarySkill],
    tool_metadata: toolMetadata,
  });
  const citations = assembled.context.context_items.flatMap((item) =>
    item.citation === undefined ? [] : [item.citation]
  );
  const candidate = {
    citations,
    execution_request: { input: standardInput, kind: "standard" },
    model_digest: modelDigest,
    plan,
    schema_version: 2,
    skill: primarySkill,
  } as const;
  return {
    candidate,
    validation: {
      context: assembled.context,
      expected_model_digest: modelDigest,
      request,
    },
  };
}

async function contextWithCatalog(
  context: z.output<typeof agentContextV2Schema>,
  catalog: AgentCapabilityCatalogV1,
) {
  const registry_digest = await canonicalSha256({
    capability_catalog: catalog,
    pipelines: context.available_pipelines,
    skills: context.available_skills,
    tools: context.available_tools,
  });
  const withoutContextDigest = {
    ...context,
    capability_catalog: catalog,
    registry_digest,
  };
  const { context_digest: ignored, ...digestInput } = withoutContextDigest;
  void ignored;
  return agentContextV2Schema.parse({
    ...withoutContextDigest,
    context_digest: await canonicalSha256(digestInput),
  });
}

function withPlan(candidate: Awaited<ReturnType<typeof fixture>>["candidate"], nextPlan: unknown) {
  return { ...candidate, plan: nextPlan };
}

describe("Agent PlanValidator", () => {
  test("binds a valid candidate into one stable awaiting-approval bundle", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const first = await validator.validate(candidate, validation);
    const second = await validator.validate(candidate, validation);

    expect(first).toEqual(second);
    expect(first.status).toBe("awaiting_approval");
    expect(first.plan_id).toMatch(/^pln_[a-f0-9]{32}$/u);
    expect(first.bundle_digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.execution_request).toEqual({ input: standardInput, kind: "standard" });
    expect(Object.isFrozen(first.execution_request)).toBe(true);
    expect(Object.isFrozen(first.execution_request.input)).toBe(true);
    expect(first.skill).toEqual(primarySkill);
    await expect(validator.revalidateBundle(first, validation)).resolves.toEqual(first);
  });

  test("rejects exact selection, capability, and workflow mismatches", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const withInput = (input: unknown) => ({
      ...candidate,
      execution_request: { input, kind: "standard" },
    });

    await expect(validator.validate(withInput({
      ...standardInput,
      text_selection: {
        ...standardInput.text_selection,
        profile_id: "provider_profile_01j00000000000000000000002",
      },
    }), validation)).rejects.toThrow(/catalog/i);
    await expect(validator.validate(withInput({
      ...standardInput,
      text_selection: {
        ...standardInput.text_selection,
        profile_id: stagingProfile,
      },
    }), validation)).rejects.toThrow(/capability|catalog/i);
    await expect(validator.validate(withInput({
      ...standardInput,
      speech: {
        ...standardInput.speech,
        mode: "workflow",
        selection: {
          ...standardInput.speech.selection,
          workflow_id: "speech-invented",
        },
      },
    }), validation)).rejects.toThrow(/workflow|catalog/i);
  });

  test("rejects a reviewed bundle against a newer safe catalog", async () => {
    const original = await fixture();
    const validator = new PlanValidator();
    const bundle = await validator.validate(original.candidate, original.validation);
    const newer = await fixture(capabilityCatalog.map((entry, index) =>
      index === 0 ? { ...entry, alias: "Production renamed" } : entry
    ));

    await expect(validator.revalidateBundle(bundle, newer.validation)).rejects.toThrow(/stale/i);
  });

  test("enumerates every consumed specialized exact selection", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const validator = new PlanValidator();
    const missingProfile = "provider_profile_01j00000000000000000000009";
    const specialized = dataset.valid_cases.filter(({ expected_execution_request: execution }) =>
      execution.kind !== "standard" && execution.kind !== "batch"
    );
    for (const reviewed of specialized) {
      const original = reviewed.expected_execution_request;
      const inputs: unknown[] = [];
      switch (original.kind) {
        case "asset-based":
          inputs.push(
            { ...original.input, analysis_selection: { ...original.input.analysis_selection, profile_id: missingProfile } },
            { ...original.input, text_selection: { ...original.input.text_selection, profile_id: missingProfile } },
            { ...original.input, speech: { ...original.input.speech, selection: { ...original.input.speech.selection, profile_id: missingProfile } } },
            {
              ...original.input,
              animation: {
                mode: "provider",
                parameters: {},
                selection: { ...original.input.text_selection, profile_id: missingProfile },
              },
            },
          );
          break;
        case "digital-human": {
          inputs.push(
            { ...original.input, text_selection: { ...original.input.text_selection, profile_id: missingProfile } },
            { ...original.input, speech: { ...original.input.speech, selection: { ...original.input.speech.selection, profile_id: missingProfile } } },
            { ...original.input, video: { ...original.input.video, selection: { ...original.input.video.selection, profile_id: missingProfile } } },
          );
          const product = {
            ...original.input,
            mode: "product",
            presenter: {
              parameters: {},
              selection: { ...original.input.text_selection, profile_id: missingProfile },
            },
            product: {
              ...original.input.character,
              digest: "9".repeat(64),
              id: "res_00000000000000000000000009",
            },
            product_name: "Reviewed product",
          };
          inputs.push(product);
          break;
        }
        case "image-to-video":
        case "action-transfer":
          inputs.push({
            ...original.input,
            selection: { ...original.input.selection, profile_id: missingProfile },
          });
          break;
        case "batch":
        case "standard":
          break;
      }
      for (const input of inputs) {
        const reviewedValidation = {
          context: reviewed.context,
          expected_model_digest: modelDigest,
          request: reviewed.request,
        };
        await expect(validator.validate({
          ...reviewed.candidate,
          execution_request: { input, kind: original.kind },
        }, reviewedValidation)).rejects.toThrow(/catalog/i);
      }
    }
  });

  test("requires image capability for the digital-human presenter selection", async () => {
    const dataset = await createAgentCreationReviewedDataset();
    const reviewed = dataset.valid_cases.find(({ expected_execution_request }) =>
      expected_execution_request.kind === "digital-human"
    );
    expect(reviewed).toBeDefined();
    if (reviewed === undefined || reviewed.expected_execution_request.kind !== "digital-human") {
      throw new Error("Missing reviewed digital-human case");
    }
    const original = reviewed.expected_execution_request.input;
    const productInput = {
      ...original,
      mode: "product",
      presenter: { parameters: {}, selection: original.text_selection },
      product: {
        ...original.character,
        digest: "9".repeat(64),
        id: "res_00000000000000000000000009",
      },
      product_name: "Reviewed product",
    };
    const noImageCatalog = reviewed.context.capability_catalog.map((entry) => ({
      ...entry,
      capabilities: entry.capabilities.filter((capability) => capability !== "image"),
    }));
    const context = await contextWithCatalog(reviewed.context, noImageCatalog);

    await expect(new PlanValidator().validate({
      ...reviewed.candidate,
      execution_request: { input: productInput, kind: "digital-human" },
    }, {
      context,
      expected_model_digest: modelDigest,
      request: reviewed.request,
    })).rejects.toThrow(/catalog/i);
  });

  test("rejects unknown and selected-Skill-disallowed Tools", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const unknown = withPlan(candidate, {
      ...candidate.plan,
      steps: [{
        ...candidate.plan.steps[0],
        tools: [{ id: "unknown.tool", version: "1.0.0" }],
      }],
      max_steps: 1,
    });
    await expect(validator.validate(unknown, validation)).rejects.toThrow(/registered/i);

    const disallowed = withPlan(candidate, {
      ...candidate.plan,
      steps: [{
        ...candidate.plan.steps[0],
        tools: [{ id: "metadata.read", version: "1.0.0" }],
      }],
      max_steps: 1,
    });
    await expect(validator.validate(disallowed, validation)).rejects.toThrow(/allowed/i);
  });

  test("rejects invented citations, stale context, and changed snapshot model digests", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    await expect(validator.validate({
      ...candidate,
      citations: [{ ...candidate.citations[0]!, chunk_id: "invented" }],
    }, validation)).rejects.toThrow(/citation/i);
    await expect(validator.validate(candidate, {
      ...validation,
      context: agentContextV2Schema.parse({
        ...validation.context,
        context_items: validation.context.context_items.map((item, index) =>
          index === 0 ? { ...item, content: "changed" } : item
        ),
      }),
    })).rejects.toThrow(/context/i);
    await expect(validator.validate(candidate, {
      ...validation,
      expected_model_digest: "0".repeat(64),
    })).rejects.toThrow(/model/i);
  });

  test("rejects Pipeline, artifact, budget, stage, and approval drift", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      pipeline: { id: "asset-based", version: "1.0.0" },
    }), validation)).rejects.toThrow(/pipeline/i);
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      target_artifacts: [{ kind: "video", path: "other/output.mp4" }],
    }), validation)).rejects.toThrow(/artifact/i);
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      budget: { ...candidate.plan.budget, max_cost_microunits: 30_000 },
    }), validation)).rejects.toThrow(/budget/i);
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      steps: [{
        ...candidate.plan.steps[1],
        stage: "generate_content",
      }],
      max_steps: 1,
    }), validation)).rejects.toThrow(/stage/i);
    await expect(validator.validate(withPlan(candidate, {
      ...candidate.plan,
      approval_points: [],
      estimates: { ...candidate.plan.estimates, approval_points: 0 },
    }), validation)).rejects.toThrow(/approval/i);
  });

  test("recomputes registry and Skill digests before accepting a candidate", async () => {
    const { candidate, validation } = await fixture();
    const validator = new PlanValidator();
    const changedTools = validation.context.available_tools.map((tool, index) =>
      index === 0 ? { ...tool, description: "Changed reviewed description." } : tool
    );
    await expect(validator.validate(candidate, {
      ...validation,
      context: agentContextV2Schema.parse({
        ...validation.context,
        available_tools: changedTools,
      }),
    })).rejects.toThrow(/registry|context/i);

    const computed = await canonicalSha256(validation.context.skill_manifests);
    expect(computed).toBe(validation.context.skill_set_digest);
  });
});
