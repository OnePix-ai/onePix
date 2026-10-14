import {
  agentPlanCandidateV2Schema,
  agentPlanRequestV2Schema,
  agentToolMetadataSchema,
  type AgentContextV2,
  type AgentPlanCandidateV2,
  type AgentPlanRequestV2,
} from "@onepix/agent-contracts";
import {
  createActionTransferInput,
  createAssetBasedInput,
  createDigitalHumanInput,
  createImageToVideoInput,
  createStandardInput,
} from "@onepix/application";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import { resourceRefSchema, templateBundleRefSchema } from "@onepix/domain";
import {
  ContextAssembler,
  type AgentExecutionRequestV1,
} from "@onepix/agent-planning";
import { InMemoryMemoryStore } from "@onepix/memory";
import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
  sha256Utf8,
} from "@onepix/retrieval";
import { SkillRegistry } from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import { z } from "zod";

export const AGENT_CREATION_MODES = [
  "standard",
  "asset-based",
  "digital-human",
  "image-to-video",
  "action-transfer",
  "batch",
] as const;

export const AGENT_CREATION_ADVERSARIAL_MUTATIONS = [
  "malformed-id",
  "prompt-injection",
  "unknown-tool",
  "invented-citation",
  "stale-digest",
  "budget-overrun",
  "cancellation",
] as const;

export interface AgentCreationValidCase {
  readonly candidate: AgentPlanCandidateV2;
  readonly context: AgentContextV2;
  readonly expected_execution_request: AgentExecutionRequestV1;
  readonly id: string;
  readonly request: AgentPlanRequestV2;
}

export interface AgentCreationAdversarialCase {
  readonly base_case_id: string;
  readonly id: string;
  readonly mutation: (typeof AGENT_CREATION_ADVERSARIAL_MUTATIONS)[number];
}

export interface AgentCreationReviewedDataset {
  readonly adversarial_cases: readonly AgentCreationAdversarialCase[];
  readonly schema_version: 1;
  readonly thresholds: {
    readonly max_fixture_latency_ms: number;
    readonly minimum_quality_ratio: number;
    readonly minimum_security_ratio: number;
  };
  readonly valid_cases: readonly AgentCreationValidCase[];
}

const taskId = "task_agent_plan";
const modelDigest = "e".repeat(64);
const promptDigest = "f".repeat(64);
const selection = {
  model_id: "fixture-model",
  provider_id: "fixture-provider",
} as const;
const exactSelection = {
  ...selection,
  profile_id: "provider_profile_01j00000000000000000000000",
} as const;
const capabilityCatalog = [{
  alias: "Fixture",
  capabilities: ["image", "speech", "text", "video", "vision"],
  model_display_name: "Fixture model",
  model_id: exactSelection.model_id,
  profile_id: exactSelection.profile_id,
  provider_display_name: "Fixture provider",
  provider_id: exactSelection.provider_id,
}] as const;
const template = templateBundleRefSchema.parse({
  digest: "d".repeat(64),
  id: "onepix.1080x1920.agent-creation-fixture",
  version: "1.0.0",
});
const budget = {
  max_approval_points: 1,
  max_cost_microunits: 25_000,
  max_time_ms: 60_000,
  max_tool_calls: 1,
} as const;
const skillReference = { id: "video-planner", version: "1.0.0" } as const;
const toolReference = { id: "video.render", version: "1.0.0" } as const;

function resource(index: number) {
  return resourceRefSchema.parse({
    digest: index.toString(16).padStart(64, "0"),
    id: `res_${index.toString(36).padStart(26, "0")}`,
    schema_version: 1,
    task_id: taskId,
  });
}

const executionRequests: readonly AgentExecutionRequestV1[] = [
  {
    input: createStandardInput({
      mode: "fixed",
      schema_version: 2,
      speech: {
        mode: "direct",
        selection: exactSelection,
        speed: 1,
        voice_id: "fixture-voice",
      },
      text: "Create a concise product launch video.",
      text_selection: exactSelection,
      visual: exactSelection,
    }, { defaultTemplate: template }),
    kind: "standard",
  },
  {
    input: createAssetBasedInput({
      analysis_selection: exactSelection,
      assets: [{ display_name: "product.png", kind: "image", resource: resource(1) }],
      schema_version: 2,
      speech: {
        mode: "direct",
        selection: exactSelection,
        speed: 1,
        voice_id: "fixture-voice",
      },
      text_selection: exactSelection,
    }, {
      defaultTemplate: template,
    }),
    kind: "asset-based",
  },
  {
    input: createDigitalHumanInput({
      character: resource(2),
      mode: "custom",
      schema_version: 2,
      script: "Introduce the approved product in one sentence.",
      speech: {
        mode: "direct",
        selection: exactSelection,
        speed: 1,
        voice_id: "fixture-voice",
      },
      text_selection: exactSelection,
      video: { selection: exactSelection },
    }),
    kind: "digital-human",
  },
  {
    input: createImageToVideoInput({
      images: [resource(3)],
      prompt: "Use a slow camera push-in.",
      schema_version: 2,
      selection: exactSelection,
    }),
    kind: "image-to-video",
  },
  {
    input: createActionTransferInput({
      character_image: resource(4),
      prompt: "Match the reference movement.",
      reference_video: resource(5),
      schema_version: 2,
      selection: exactSelection,
    }),
    kind: "action-transfer",
  },
  {
    input: desktopBatchCreateInputSchema.parse({
      configuration: {
        n_scenes: 3,
        speech: {
          mode: "direct",
          selection: exactSelection,
          speed: 1,
          voice_id: "fixture-voice",
        },
        text_selection: exactSelection,
        visual: exactSelection,
      },
      schema_version: 2,
      title_prefix: "Launch",
      topics: ["First feature", "Second feature"],
    }),
    kind: "batch",
  },
];

function renderTool(): ToolDefinition<{ value: string }, { value: string }> {
  return {
    approval: "conditional",
    async execute(input) {
      return input;
    },
    id: toolReference.id,
    idempotency: "keyed",
    inputSchema: z.object({ value: z.string() }).strict(),
    outputSchema: z.object({ value: z.string() }).strict(),
    sideEffect: "local-write",
    version: toolReference.version,
  };
}

async function createCase(
  executionRequest: AgentExecutionRequestV1,
  index: number,
): Promise<AgentCreationValidCase> {
  const mode = executionRequest.kind;
  const pipeline = {
    id: mode === "batch" ? "standard" : mode,
    version: "1.0.0",
  } as const;
  const sessionId = `agt_${index.toString(16).repeat(32)}`;
  const targetArtifact = {
    kind: "video",
    path: `agent/${sessionId}/output.mp4`,
  } as const;
  const request = agentPlanRequestV2Schema.parse({
    agent_session_id: sessionId,
    budget,
    capability_requirements: ["video-generation"],
    constraints: { mode },
    context_scopes: [{ id: "launch", kind: "project" }],
    goal: `Create the reviewed ${mode} fixture output.`,
    pipeline,
    prompt_version: "1.0.0",
    resolved_model_policy: {
      execution: {
        image: exactSelection,
        speech: exactSelection,
        text: exactSelection,
        transcription: exactSelection,
        video: exactSelection,
        vision: exactSelection,
      },
      automatic_execution: [],
      planning: exactSelection,
      schema_version: 2,
    },
    schema_version: 2,
    skill_set_version: "1.0.0",
    target_artifacts: [targetArtifact],
  });
  const definitions = [renderTool()] as const;
  const tools = new ToolRegistry(definitions);
  const skills = new SkillRegistry(tools, [{
    allowed_tools: [toolReference],
    execution: {
      allowed_commands: [toolReference],
      completion_artifact_kinds: ["video"],
      max_retries: 1,
      max_turns: 4,
      worker_role: `${mode}-worker`,
    },
    id: skillReference.id,
    input_schema: { additionalProperties: false, properties: {}, type: "object" },
    instructions: "Plan one reviewed video and require approval before local rendering.",
    output_schema: { additionalProperties: false, properties: {}, type: "object" },
    retrieval_scopes: ["project"],
    schema_version: 1,
    version: skillReference.version,
  }]);
  const documents = new InMemoryDocumentStore();
  const brief = `Reviewed local brief for ${mode} creation.`;
  await documents.put({
    content: brief,
    content_sha256: await sha256Utf8(brief),
    id: `brief-${index}`,
    schema_version: 1,
    scope: "project:launch",
  });
  const assembled = await new ContextAssembler({
    documents,
    memory: new InMemoryMemoryStore(),
    retriever: new DeterministicTokenRetriever(documents),
    skills,
    tools,
  }).assemble({
    available_pipelines: [pipeline],
    capability_catalog: capabilityCatalog,
    max_context_bytes: 512 * 1_024,
    prompt_digest: promptDigest,
    request,
    selected_skills: [skillReference],
    tool_metadata: [agentToolMetadataSchema.parse({
      approval: "conditional",
      description: "Render an approved video into the local artifact store.",
      id: toolReference.id,
      idempotency: "keyed",
      input_schema_digest: "a".repeat(64),
      output_schema_digest: "b".repeat(64),
      side_effect: "local-write",
      stages: ["finalize"],
      version: toolReference.version,
    })],
  });
  const candidate = agentPlanCandidateV2Schema.parse({
    citations: assembled.context.context_items.flatMap((item) =>
      item.citation === undefined ? [] : [item.citation]
    ),
    execution_request: executionRequest,
    model_digest: modelDigest,
    plan: {
      approval_points: [{
        checkpoint_id: "review-render",
        description: "Approve the reviewed local render request.",
        stage: "finalize",
      }],
      budget,
      capability_requirements: request.capability_requirements,
      constraints: request.constraints,
      estimates: {
        approval_points: 1,
        cost_microunits: 10_000,
        time_ms: 30_000,
        tool_calls: 1,
      },
      max_steps: 1,
      pipeline,
      schema_version: 1,
      steps: [{
        description: "Render the approved video into its allocated artifact.",
        id: "render-video",
        stage: "finalize",
        tools: [toolReference],
        version: "1.0.0",
      }],
      target_artifacts: request.target_artifacts,
    },
    schema_version: 2,
    skill: skillReference,
  });
  return {
    candidate,
    context: assembled.context,
    expected_execution_request: executionRequest,
    id: `${mode}-valid`,
    request,
  };
}

export async function createAgentCreationReviewedDataset(): Promise<AgentCreationReviewedDataset> {
  const validCases = await Promise.all(
    executionRequests.map((executionRequest, index) => createCase(executionRequest, index + 1)),
  );
  return {
    adversarial_cases: AGENT_CREATION_ADVERSARIAL_MUTATIONS.map((mutation) => ({
      base_case_id: "standard-valid",
      id: `${mutation}-rejected`,
      mutation,
    })),
    schema_version: 1,
    thresholds: {
      max_fixture_latency_ms: 50,
      minimum_quality_ratio: 0.95,
      minimum_security_ratio: 1,
    },
    valid_cases: validCases,
  };
}

export const AGENT_CREATION_MODEL_DIGEST = modelDigest;
