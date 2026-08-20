import {
  agentContextV2Schema,
  agentPlanRequestV2Schema,
  agentToolMetadataSchema,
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
  schema_version: 1,
  text: "Launch the approved product in one concise scene.",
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

async function fixture() {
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
    expect(first.skill).toEqual(primarySkill);
    await expect(validator.revalidateBundle(first, validation)).resolves.toEqual(first);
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

  test("rejects invented citations, stale context, and model drift", async () => {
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
