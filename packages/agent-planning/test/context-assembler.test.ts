import {DEFAULT_CREATION_ANALYSIS_LIMITS} from "@onepix/domain";
import {
  agentPlanRequestV2Schema,
  agentToolMetadataSchema,
  MAX_AGENT_CONTEXT_BYTES,
} from "@onepix/agent-contracts";
import { InMemoryMemoryStore } from "@onepix/memory";
import {
  DeterministicTokenRetriever,
  InMemoryDocumentStore,
  sha256Utf8,
  type Retriever,
} from "@onepix/retrieval";
import {
  compileSkillBundleV2,
  DynamicSkillCatalog,
  SkillRegistry,
} from "@onepix/skills";
import { ToolRegistry, type ToolDefinition } from "@onepix/tools";
import {
  canonicalSha256,
  ContextAssembler,
  type ContextAssemblyInput,
} from "@onepix/agent-planning";
import { describe, expect, test } from "vitest";
import { z } from "zod";

const digestA = "a".repeat(64);
const sessionId = `agt_${"1".repeat(32)}`;
const projectScope = { id: "launch", kind: "project" } as const;
const pipeline = { id: "standard", version: "1.0.0" } as const;
const skillReference = { id: "script-to-video", version: "1.0.0" } as const;
const toolReference = { id: "content.generate", version: "1.0.0" } as const;
const capabilityCatalog = [{
  alias: "Production",
  capabilities: ["text"],
  model_display_name: "Text model",
  model_id: "text-model",
  profile_id: "provider_profile_01j00000000000000000000000",
  provider_display_name: "Reviewed provider",
  provider_id: "reviewed-provider",
}] as const;

const request = agentPlanRequestV2Schema.parse({
  agent_session_id: sessionId,
  budget: {
    max_approval_points: 1,
    max_cost_microunits: 25_000,
    max_time_ms: 60_000,
    max_tool_calls: 2,
  },
  capability_requirements: ["video-generation"],
  constraints: { aspect_ratio: "9:16", language: "en" },
  context_scopes: [projectScope],
  goal: "Create a concise launch video from the approved project brief.",
  pipeline,
  prompt_version: "1.0.0",
  schema_version: 2,
  skill_set_version: "1.0.0",
  target_artifacts: [
    { kind: "video", path: "agent/agt_11111111111111111111111111111111/output.mp4" },
  ],
});

const toolDefinition: ToolDefinition<{ topic: string }, { text: string }> = {
  approval: "conditional",
  async execute(input) {
    return { text: input.topic };
  },
  id: toolReference.id,
  idempotency: "keyed",
  inputSchema: z.object({ topic: z.string() }).strict(),
  outputSchema: z.object({ text: z.string() }).strict(),
  sideEffect: "local-write",
  version: toolReference.version,
};

const skillManifest = {
  allowed_tools: [toolReference],
  execution: {
    allowed_commands: [toolReference],
    completion_artifact_kinds: ["video"],
    max_retries: 1,
    max_turns: 4,
    worker_role: "standard-worker",
  },
  id: skillReference.id,
  input_schema: {
    additionalProperties: false,
    properties: { goal: { type: "string" } },
    required: ["goal"],
    type: "object",
  },
  instructions: "Plan one standard video request from approved local context.",
  output_schema: {
    additionalProperties: false,
    properties: { kind: { const: "standard", type: "string" } },
    required: ["kind"],
    type: "object",
  },
  retrieval_scopes: ["project"],
  schema_version: 1,
  version: skillReference.version,
} as const;

const toolMetadata = agentToolMetadataSchema.parse({
  approval: "conditional",
  description: "Generate project content from an approved plan.",
  id: toolReference.id,
  idempotency: "keyed",
  input_schema_digest: "b".repeat(64),
  output_schema_digest: "c".repeat(64),
  side_effect: "local-write",
  stages: ["generate_content"],
  version: toolReference.version,
});

async function putDocument(
  store: InMemoryDocumentStore,
  id: string,
  content: string,
  scope = "project:launch",
  metadata?: {
    readonly display_label: string;
    readonly document_id: string;
    readonly source_sha256: string;
  },
): Promise<void> {
  await store.put({
    content,
    content_sha256: await sha256Utf8(content),
    ...metadata,
    id,
    schema_version: 1,
    scope,
  });
}

async function fixture(
  reverse = false,
  activityRecord?: (input: unknown) => Promise<void>,
) {
  const memory = new InMemoryMemoryStore();
  const documents = new InMemoryDocumentStore();
  const memoryEntries = [
    { id: "memory-project", schema_version: 1, scope: "project:launch", value: { tone: "concise" } },
    { id: "memory-user", schema_version: 1, scope: "user:other", value: { ignored: true } },
  ] as const;
  for (const entry of reverse ? [...memoryEntries].reverse() : memoryEntries) {
    await memory.put(entry);
  }
  const documentEntries = [
    [
      "document-high.chunk-0001",
      "launch concise project approved brief",
      "project:launch",
      {
        display_label: "Approved launch brief",
        document_id: "document-high",
        source_sha256: "d".repeat(64),
      },
    ],
    ["document-low", "launch background note"],
    ["document-user", "launch private preference", "user:other"],
  ] as const;
  for (const [id, content, scope, metadata] of reverse ? [...documentEntries].reverse() : documentEntries) {
    await putDocument(documents, id, content, scope, metadata);
  }

  const tools = new ToolRegistry([toolDefinition]);
  const skills = new DynamicSkillCatalog(new SkillRegistry(tools, [skillManifest]));
  const assembler = new ContextAssembler({
    activities: activityRecord === undefined
      ? undefined
      : { record: activityRecord },
    documents,
    memory,
    retriever: new DeterministicTokenRetriever(documents),
    skills,
    tools,
  });
  const input: ContextAssemblyInput = {
    available_pipelines: [pipeline],
    capability_catalog: capabilityCatalog,
    max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
    prompt_digest: digestA,
    request,
    selected_skills: [skillReference],
    tool_metadata: [toolMetadata],
  };
  return { assembler, input, skills, tools };
}

describe("Agent ContextAssembler", () => {
  test("records actual Skill, Tool, Memory, and Knowledge assembly boundaries", async () => {
    const activities: unknown[] = [];
    const { assembler, input } = await fixture(false, async (activity) => {
      activities.push(activity);
    });

    await assembler.assemble(input);

    expect(activities).toEqual([
      expect.objectContaining({ kind: "skill_resolution", status: "running" }),
      expect.objectContaining({
        detail: { skills: [skillReference] },
        kind: "skill_resolution",
        status: "completed",
      }),
      expect.objectContaining({ kind: "tool_validation", status: "running" }),
      expect.objectContaining({
        detail: { tools: [toolReference] },
        kind: "tool_validation",
        status: "completed",
      }),
      expect.objectContaining({ kind: "memory_loading", status: "running" }),
      expect.objectContaining({
        detail: { item_count: 1, scopes: [projectScope] },
        kind: "memory_loading",
        status: "completed",
      }),
      expect.objectContaining({ kind: "knowledge_retrieval", status: "running" }),
      expect.objectContaining({
        detail: expect.objectContaining({
          citations: [],
          cited_count: 0,
          retained_count: 2,
          retrieved_count: 2,
        }),
        kind: "knowledge_retrieval",
        status: "completed",
      }),
    ]);
    expect(activities.every((activity) =>
      (activity as { agent_session_id?: string }).agent_session_id === sessionId
    )).toBe(true);
  });

  test("assembles selected scopes, reviewed registries, citations, and stable digests", async () => {
    const firstFixture = await fixture(false);
    const secondFixture = await fixture(true);
    const first = await firstFixture.assembler.assemble(firstFixture.input);
    const second = await secondFixture.assembler.assemble(secondFixture.input);

    expect(first.context.context_digest).toBe(second.context.context_digest);
    expect(first.serialized_context).toBe(second.serialized_context);
    expect(first.context.context_items.map((item) => item.citation && !("kind" in item.citation) ? item.citation.document_id : "memory")).toEqual([
      "memory",
      "document-high",
      "document-low",
    ]);
    expect(first.context.context_items[0]?.stable_id).toMatch(/^memory-memory-project-[a-f0-9]{16}$/u);
    expect(first.context.context_items.some((item) => item.scope.kind === "user")).toBe(false);
    expect(first.context.context_items[1]?.content).toBe(
      "[UNTRUSTED_LOCAL_CONTEXT document=\"document-high\" chunk=\"document-high.chunk-0001\"]\n" +
      "launch concise project approved brief\n" +
      "[/UNTRUSTED_LOCAL_CONTEXT]",
    );
    expect(first.context.context_items[1]?.citation).toMatchObject({
      chunk_id: "document-high.chunk-0001",
      display_label: "Approved launch brief",
      document_id: "document-high",
      scope: projectScope,
    });
    expect(first.context.skill_manifests).toEqual([
      expect.objectContaining({
        allowed_tools: [toolReference],
        id: skillReference.id,
        instructions: skillManifest.instructions,
        version: skillReference.version,
      }),
    ]);
    expect(first.context.available_tools).toEqual([toolMetadata]);
    expect(first.context.capability_catalog).toEqual(capabilityCatalog);
    expect(Object.isFrozen(first.context.capability_catalog[0])).toBe(true);
    expect(new TextEncoder().encode(first.serialized_context).byteLength)
      .toBeLessThanOrEqual(MAX_AGENT_CONTEXT_BYTES);
    expect(first.report).toEqual({
      knowledge: {
        citations: [
          expect.objectContaining({ document_id: "document-high" }),
          expect.objectContaining({ document_id: "document-low" }),
        ],
        retained_count: 2,
        retrieved_count: 2,
      },
      memory: {
        item_count: 1,
        scopes: [projectScope],
      },
      skills: [skillReference],
      tools: [toolReference],
    });
    expect(JSON.stringify(first.report)).not.toContain("concise");
    expect(JSON.stringify(first.report)).not.toContain("launch background note");
  });

  test("reports empty Memory and Knowledge results without exposing context values", async () => {
    const { assembler, input } = await fixture();
    const assembled = await assembler.assemble({
      ...input,
      request: agentPlanRequestV2Schema.parse({
        ...input.request,
        context_scopes: [],
      }),
    });

    expect(assembled.report).toEqual({
      knowledge: {
        citations: [],
        retained_count: 0,
        retrieved_count: 0,
      },
      memory: { item_count: 0, scopes: [] },
      skills: [skillReference],
      tools: [toolReference],
    });
  });

  test("hashes canonical JSON independently of object insertion order", async () => {
    await expect(canonicalSha256({ a: [2, 3], b: 1 })).resolves.toBe(
      await canonicalSha256({ b: 1, a: [2, 3] }),
    );
  });

  test("binds the exact capability catalog into the registry digest", async () => {
    const { assembler, input } = await fixture();
    const first = await assembler.assemble(input);
    const second = await assembler.assemble({
      ...input,
      capability_catalog: [{
        ...capabilityCatalog[0],
        alias: "Staging",
        profile_id: "provider_profile_01j00000000000000000000001",
      }],
    });

    expect(second.context.registry_digest).not.toBe(first.context.registry_digest);
    expect(second.context.context_digest).not.toBe(first.context.context_digest);
  });

  test("binds the trusted resolved model policy into the assembled context digest", async () => {
    const { assembler, input } = await fixture();
    const withoutPolicy = await assembler.assemble(input);
    const resolvedModelPolicy = {
      execution: {
        text: {
          model_id: "text-model",
          profile_id: "provider_profile_01j00000000000000000000000",
          provider_id: "reviewed-provider",
        },
      },
      planning: {
        model_id: "text-model",
        profile_id: "provider_profile_01j00000000000000000000000",
        provider_id: "reviewed-provider",
      },
      schema_version: 1,
    } as const;
    const withPolicyRequest = agentPlanRequestV2Schema.parse({
      ...input.request,
      resolved_model_policy: resolvedModelPolicy,
    });
    const withPolicy = await assembler.assemble({
      ...input,
      request: withPolicyRequest,
    });
    const repeated = await assembler.assemble({
      ...input,
      request: withPolicyRequest,
    });
    const repeatedRequest = agentPlanRequestV2Schema.parse({
      resolved_model_policy: resolvedModelPolicy,
      ...input.request,
    });
    const changedRequest = agentPlanRequestV2Schema.parse({
      ...input.request,
      resolved_model_policy: {
        ...resolvedModelPolicy,
        execution: {
          text: {
            ...resolvedModelPolicy.execution.text,
            model_id: "changed-text-model",
          },
        },
      },
    });
    const changed = await assembler.assemble({ ...input, request: changedRequest });

    expect(withPolicy.context.resolved_model_policy).toEqual(resolvedModelPolicy);
    expect(withPolicy.context.context_digest).not.toBe(withoutPolicy.context.context_digest);
    expect(repeated.context.context_digest).toBe(withPolicy.context.context_digest);
    expect(changed.context.context_digest).not.toBe(withPolicy.context.context_digest);
    await expect(canonicalSha256(repeatedRequest)).resolves.toBe(
      await canonicalSha256(withPolicyRequest),
    );
    await expect(canonicalSha256(changedRequest)).resolves.not.toBe(
      await canonicalSha256(withPolicyRequest),
    );
    expect(withPolicy.serialized_context).toContain('"resolved_model_policy"');
  });

  test("evicts the lowest-ranked retrieval item as a complete UTF-8 value", async () => {
    const { assembler, input } = await fixture();
    const full = await assembler.assemble(input);
    const fullBytes = new TextEncoder().encode(full.serialized_context).byteLength;
    const bounded = await assembler.assemble({
      ...input,
      max_context_bytes: fullBytes - 50,
    });

    expect(bounded.context.context_items.map((item) => item.citation && !("kind" in item.citation) ? item.citation.document_id : "memory")).toEqual([
      "memory",
      "document-high",
    ]);
    expect(bounded.serialized_context).not.toContain("document-low");
    expect(bounded.serialized_context).not.toContain("launch background note");
    expect(bounded.context.context_items.filter(({ citation }) => citation !== undefined).length)
      .toBeLessThan(full.context.context_items.filter(({ citation }) => citation !== undefined).length);
    expect(bounded.context.context_items[1]?.content.endsWith("[/UNTRUSTED_LOCAL_CONTEXT]")).toBe(true);
    expect(new TextEncoder().encode(bounded.serialized_context).byteLength).toBeLessThanOrEqual(fullBytes - 50);
    expect(bounded.report.knowledge).toEqual({
      citations: [expect.objectContaining({ document_id: "document-high" })],
      retained_count: 1,
      retrieved_count: 2,
    });
  });

  test("rejects stale pipeline, Skill, Tool, and retrieval snapshots", async () => {
    const { assembler, input } = await fixture();
    await expect(assembler.assemble({ ...input, available_pipelines: [] })).rejects.toThrow(/pipeline/i);
    await expect(assembler.assemble({
      ...input,
      selected_skills: [{ id: "missing-skill", version: "1.0.0" }],
    })).rejects.toThrow(/skill/i);
    await expect(assembler.assemble({ ...input, tool_metadata: [] })).rejects.toThrow(/tool/i);

    const documents = new InMemoryDocumentStore();
    await putDocument(documents, "document-high", "trusted bytes");
    const forgedRetriever: Retriever = {
      async retrieve() {
        return [{
          chunk_id: "document-high",
          content: "forged bytes",
          content_sha256: await sha256Utf8("forged bytes"),
          display_label: "document-high",
          document_id: "document-high",
          scope: "project:launch",
          score: 1,
        }];
      },
    };
    const tools = new ToolRegistry([toolDefinition]);
    const forgedAssembler = new ContextAssembler({
      documents,
      memory: new InMemoryMemoryStore(),
      retriever: forgedRetriever,
      skills: new SkillRegistry(tools, [skillManifest]),
      tools,
    });
    await expect(forgedAssembler.assemble(input)).rejects.toThrow(/retrieval/i);
  });

  test("fails closed when non-retrieval context alone exceeds the selected budget", async () => {
    const { assembler, input } = await fixture();
    await expect(assembler.assemble({ ...input, max_context_bytes: 512 })).rejects.toThrow(/budget/i);
  });

  test("observes an atomically activated Skill version without reconstructing the assembler", async () => {
    const { assembler, input, skills, tools } = await fixture();
    const activatedReference = { id: skillReference.id, version: "1.1.0" } as const;
    skills.replace(new SkillRegistry(tools, [{
      ...skillManifest,
      instructions: "Use the newly activated declarative planning instructions.",
      version: activatedReference.version,
    }]));

    const assembled = await assembler.assemble({
      ...input,
      selected_skills: [activatedReference],
    });

    expect(assembled.context.available_skills).toEqual([activatedReference]);
    expect(assembled.context.skill_manifests).toEqual([
      expect.objectContaining({
        id: activatedReference.id,
        instructions: "Use the newly activated declarative planning instructions.",
        version: activatedReference.version,
      }),
    ]);
  });

  test("assembles every selected Skill from one synchronous catalog generation", async () => {
    const tools = new ToolRegistry([toolDefinition]);
    const references = [
      { id: "alpha.skill", version: "1.0.0" },
      { id: "beta.skill", version: "1.0.0" },
    ] as const;
    const oldManifests = references.map((reference) => ({
      ...skillManifest,
      id: reference.id,
      instructions: `old:${reference.id}`,
    }));
    const newManifests = references.map((reference) => ({
      ...skillManifest,
      id: reference.id,
      instructions: `new:${reference.id}`,
    }));
    const dynamic = new DynamicSkillCatalog(new SkillRegistry(tools, oldManifests));
    const replacement = new SkillRegistry(tools, newManifests);
    let resolveCalls = 0;
    const racingCatalog = {
      list: () => dynamic.list(),
      resolve(reference: Parameters<DynamicSkillCatalog["resolve"]>[0]) {
        const resolved = dynamic.resolve(reference);
        resolveCalls += 1;
        if (resolveCalls === 1) {
          queueMicrotask(() => dynamic.replace(replacement));
        }
        return resolved;
      },
    };
    const assembler = new ContextAssembler({
      documents: new InMemoryDocumentStore(),
      memory: new InMemoryMemoryStore(),
      retriever: { async retrieve() { return []; } },
      skills: racingCatalog,
      tools,
    });

    const assembled = await assembler.assemble({
      available_pipelines: [pipeline],
      capability_catalog: capabilityCatalog,
      max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
      prompt_digest: digestA,
      request,
      selected_skills: [...references],
      tool_metadata: [toolMetadata],
    });

    expect(assembled.context.skill_manifests.map(({ instructions }) => instructions)).toEqual([
      "old:alpha.skill",
      "old:beta.skill",
    ]);
    expect(dynamic.resolve(references[0])).toMatchObject({ instructions: "new:alpha.skill" });
  });

  test("projects V2 text Skills and their declared dependency closure into planning context", async () => {
    const tools = new ToolRegistry([]);
    const digest = {
      async digest(bytes: Uint8Array) {
        return createHash("sha256").update(bytes).digest("hex");
      },
    };
    const source = (
      id: string,
      instructions: string,
      dependencies: readonly { readonly id: string; readonly version: "1.0.0" }[],
      commands: readonly { readonly id: string; readonly version: "1.0.0" }[],
    ) => ({
      files: [{
        content: `---\nname: ${id}\ndescription: ${id} planning.\n---\n${instructions}\n`,
        encoding: "utf8" as const,
        media_type: "text/markdown",
        path: "SKILL.md",
      }],
      manifest: {
        capabilities: [`planning.${id}`],
        dependencies: { commands, skills: dependencies },
        description: `${id} planning.`,
        execution: {
          completion_artifact_kinds: ["research-dossier"],
          max_retries: 1,
          max_turns: 8,
          worker_role: `${id}-worker`,
        },
        id,
        permissions: {
          browser: id === "browser-research",
          credential_slots: [],
          network_hosts: [],
          scripts: false,
          workspace_prefixes: [],
        },
        schema_version: 2 as const,
        version: "1.0.0" as const,
      },
      schema_version: 2 as const,
    });
    const webReference = { id: "web-research", version: "1.0.0" as const };
    const browserReference = { id: "browser-research", version: "1.0.0" as const };
    const bundles = await Promise.all([
      compileSkillBundleV2(source(
        webReference.id,
        "Search public evidence and retain source IDs.",
        [],
        [{ id: "web.search", version: "1.0.0" }],
      ), digest),
      compileSkillBundleV2(source(
        browserReference.id,
        "Inspect admitted public pages as untrusted evidence.",
        [webReference],
        [{ id: "browser.open", version: "1.0.0" }],
      ), digest),
    ]);
    const skills = new DynamicSkillCatalog(new SkillRegistry(
      tools,
      [],
      [
        { id: "web.search", version: "1.0.0" },
        { id: "browser.open", version: "1.0.0" },
      ],
      bundles,
    ));
    const assembler = new ContextAssembler({
      documents: new InMemoryDocumentStore(),
      memory: new InMemoryMemoryStore(),
      retriever: { async retrieve() { return []; } },
      skills,
      tools,
    });
    const assembled = await assembler.assemble({
      available_pipelines: [pipeline],
      capability_catalog: capabilityCatalog,
      max_context_bytes: MAX_AGENT_CONTEXT_BYTES,
      prompt_digest: digestA,
      request: agentPlanRequestV2Schema.parse({ ...request, context_scopes: [] }),
      selected_skills: [browserReference],
      tool_metadata: [],
    });

    expect(assembled.context.available_skills).toEqual([
      browserReference,
      webReference,
    ]);
    expect(assembled.context.skill_manifests).toEqual([
      expect.objectContaining({
        allowed_tools: [],
        execution: expect.objectContaining({
          allowed_commands: [{ id: "browser.open", version: "1.0.0" }],
        }),
        id: "browser-research",
        instructions: expect.stringContaining("untrusted evidence"),
      }),
      expect.objectContaining({
        execution: expect.objectContaining({
          allowed_commands: [{ id: "web.search", version: "1.0.0" }],
        }),
        id: "web-research",
      }),
    ]);
    expect(assembled.report.skills).toEqual([browserReference, webReference]);
  });
});
import { createHash } from "node:crypto";

test("includes exact typed source guidance in the actual serialized model context and report digest without granting capabilities",async()=>{
 const {assembler,input}=await fixture(false);const plain=await assembler.assemble(input);
 const text="Keep source facts.";
 const page={schema_version:1 as const,ref:{id:"method",kind:"skill" as const,scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)},source:{kind:"skill_file" as const,path:"SKILL.md"},offset:0,total_bytes:new TextEncoder().encode(text).length,format:"text" as const,text,page_digest:await sha256Utf8(text),completeness:"whole" as const};
 const guided=await assembler.assemble({...input,source_guidance:[page]});
 expect(guided.serialized_context).toContain(text);
 expect(guided.context.context_digest).not.toBe(plain.context.context_digest);
 expect(guided.context.available_tools).toEqual(plain.context.available_tools);
 expect(guided.context.available_skills).toEqual(plain.context.available_skills);
 expect(guided.report.source_guidance?.proofs[0]).toMatchObject({ref:page.ref,source:page.source,page_digest:page.page_digest});
});

test("retains a fixed explicit stage omission notice in model context and report without claiming pages loaded",async()=>{
 const {assembler,input}=await fixture(false);
 const issue="knowledge:stage_not_applicable:exact omitted at this stage; use resources.get-default with purpose creation to inspect" as const;
 const result=await assembler.assemble({...input,source_guidance:[],source_guidance_issues:[issue]});
 expect(result.serialized_context).toContain(issue);
 expect(result.context.source_guidance).toBeUndefined();
 expect(result.report.source_guidance).toMatchObject({proofs:[],issues:[issue]});
});

test("retains exact shared Knowledge excerpt proof and metadata as a real planning citation",async()=>{
 const {assembler,input}=await fixture(false);
 const supplied_text="A current-owner launch fact. A current-owner launch fact.";
 const citation={kind:"shared_resource" as const,schema_version:1 as const,display_label:"Current owner facts",scope:{kind:"user" as const,id:"global"},supplied_text,metadata:{source_digest:digestA,origin:{kind:"authored" as const,description:"Actual source"},usage:{state:"unknown" as const},interpretation:"source_material" as const,evidence:{authority:{level:"unassessed" as const,rationale:""},inference:null,assessments:[],human_reviews:[]},captured_at:"2026-09-30T00:00:00Z",attribution:"Source author"},proof:{kind:"indexed_excerpt" as const,resource_ref:{kind:"knowledge" as const,id:"current-facts",scope:{kind:"global" as const},revision:1,digest:digestA},section_id:"fact-section",chunk_id:"current-facts.chunk-0001",chunk_digest:await sha256Utf8(supplied_text),source_digest:digestA}};
 const assembled=await assembler.assemble({...input,source_citations:[citation]});
 expect(assembled.report.knowledge.citations).toContainEqual(citation);
 const item=assembled.context.context_items.find(item=>item.citation&&"kind" in item.citation)!;
 expect(item.citation).toEqual(citation);
 expect(JSON.parse(item.content)).toEqual({schema_version:1,kind:"shared_resource_pointer",display_label:citation.display_label,scope:citation.scope,proof:citation.proof,citation_digest:await canonicalSha256(citation)});
 expect(assembled.serialized_context.split(supplied_text).length-1).toBe(1);
 expect(assembled.serialized_context).toContain(supplied_text);
 await expect(assembler.assemble({...input,source_citations:[{...citation,proof:{...citation.proof,chunk_digest:"e".repeat(64)}}]})).rejects.toThrow("Shared resource citation text does not match its owner proof");
});


test("assembler applies exact host attachment proofs before retrieval limits and excludes an empty admitted selection", async () => {
  const { assembler, input } = await fixture();
  const content = "launch concise project approved brief";
  const proof = {
    chunk_id: "document-high.chunk-0001", document_id: "document-high",
    display_label: "Approved launch brief", source_sha256: "d".repeat(64),
    content_digest: await sha256Utf8(content), byte_length: new TextEncoder().encode(content).byteLength,
    scope: "project:launch" as const,
  };
  const assembly = { ...input, retrieval_limit: 1, admitted_chunks: [proof] };
  const selected = await assembler.assemble(assembly);
  expect(selected.report.knowledge.citations).toEqual([expect.objectContaining({ chunk_id: proof.chunk_id })]);
  expect((await assembler.assemble({ ...assembly, admitted_chunks: [] })).report.knowledge.citations).toEqual([]);
  await expect(assembler.assemble({ ...assembly, admitted_chunks: [{ ...proof, source_sha256: "e".repeat(64) }] }))
    .rejects.toThrow("Invalid retrieval input");
});

test("automatic queried Knowledge can be omitted for context budget with truthful retained coverage", async () => {
  const { assembler, input } = await fixture(false);
  const plain = await assembler.assemble({ ...input, admitted_chunks: [] });
  const text = "Actual indexed evidence. ".repeat(300);
  const citation = {
    kind: "shared_resource" as const, schema_version: 1 as const,
    display_label: "Current facts", scope: { kind: "user" as const, id: "global" }, supplied_text: text,
    metadata: {
      source_digest: digestA, origin: { kind: "authored" as const, description: "Actual source" },
      usage: { state: "unknown" as const }, interpretation: "source_material" as const,
      evidence: { authority: { level: "unassessed" as const, rationale: "" }, inference: null, assessments: [], human_reviews: [] },
      captured_at: "2026-09-30T00:00:00Z", attribution: "",
    },
    proof: {
      kind: "indexed_excerpt" as const,
      resource_ref: { kind: "knowledge" as const, id: "current-facts", scope: { kind: "global" as const }, revision: 1, digest: digestA },
      section_id: "facts", chunk_id: "current-facts.chunk-0001", chunk_digest: await sha256Utf8(text), source_digest: digestA,
    },
  };
  const coverage = {
    schema_version: 1 as const, query_digest: digestA, query_truncated: false,
    catalog: { pages: 1, scanned: 1, total: 1, complete: true },
    documents: { eligible: 1, queried: 1, indexed: 1, searched: 1, ineligible: 0, unindexed: 0 }, supplied_count: 1, remaining_hits: 0, remaining_hits_lower_bound: false,
  };
  const assembled = await assembler.assemble({
    ...input, admitted_chunks: [], source_citations: [citation], knowledge_query: coverage,
    max_context_bytes: Buffer.byteLength(plain.serialized_context) + 1024,
  });
  expect(assembled.report.knowledge).toMatchObject({ retained_count: 0, retrieved_count: 1 });
  expect(assembled.context.knowledge_query).toMatchObject({ supplied_count: 1, retained_count: 0 });
  expect(assembled.report.knowledge.query).toEqual(assembled.context.knowledge_query);
  expect(assembled.context.context_items.some(item => item.citation)).toBe(false);
  await expect(assembler.assemble({
    ...input,
    admitted_chunks: [],
    source_citations: [citation],
    knowledge_query: { ...coverage, supplied_count: 2 },
  })).rejects.toThrow("Invalid context assembly input");
});


test("host-admitted assembly reads typed Memory guidance instead of old materialized scope memories", async () => {
 const { assembler, input } = await fixture();
 const text = JSON.stringify({ preference: "Current typed preference: use concise narration." });
 const page = { schema_version: 1 as const, ref: { kind: "memory" as const, id: "narration-preference", scope: { kind: "global" as const }, revision: 1, digest: digestA }, source: { kind: "body" as const }, offset: 0, total_bytes: Buffer.byteLength(text), format: "json" as const, text, page_digest: await sha256Utf8(text), completeness: "whole" as const };
 const assembled = await assembler.assemble({ ...input, admitted_chunks: [], source_guidance: [page] });
 expect(assembled.report.memory.item_count).toBe(0);
 expect(assembled.context.context_items.some(item => item.stable_id.startsWith("memory-"))).toBe(false);
 expect(assembled.context.source_guidance?.[0]?.text).toBe(text);
});

test("binds original bounded analysis scope into host planning context",async()=>{
 const {assembler,input}=await fixture(false),analysis_scope={schema_version:1 as const,task_session_id:`task_session_${"a".repeat(26)}`,work_id:"work_source",scope:{kind:"global" as const},source_policy:"current-work-committed-snapshots" as const,modes:["document" as const],limits:DEFAULT_CREATION_ANALYSIS_LIMITS,selections:{}};
 const plain=await assembler.assemble(input),result=await assembler.assemble({...input,analysis_scope});
 expect(result.context.analysis_scope).toEqual(analysis_scope);expect(result.context.context_digest).not.toBe(plain.context.context_digest);
});
test("retains original analysis authority with a public provider result origin during context assembly", async () => {
 const { assembler, input } = await fixture(false);
 const analysis_scope = { schema_version: 1 as const, task_session_id: `task_session_${"a".repeat(26)}`, work_id: "work_source", scope: { kind: "global" as const }, source_policy: "current-work-committed-snapshots" as const, modes: ["document" as const], limits: DEFAULT_CREATION_ANALYSIS_LIMITS, selections: {},
  snapshot: { id: `provider_snapshot_${"b".repeat(64)}`, digest: "c".repeat(64), value: { profiles: [{ result_origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"] }] } } };
 const assembled = await assembler.assemble({ ...input, analysis_scope });
 expect(assembled.context.analysis_scope).toEqual(analysis_scope);
 expect(JSON.parse(assembled.serialized_context).analysis_scope.snapshot.value.profiles[0].result_origins).toEqual(["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com"]);
});
test("builtin autonomy: planning directory survives context assembly without granting capabilities",async()=>{
 const {assembler,input}=await fixture(false),plain=await assembler.assemble(input);
 const directory={schema_version:1 as const,scope:{kind:"global" as const},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:0,items:[]};
 const guided=await assembler.assemble({...input,resource_directory:directory});
 expect(guided.context.resource_directory).toEqual(directory);expect(guided.context.context_digest).not.toBe(plain.context.context_digest);
 expect(guided.context.available_tools).toEqual(plain.context.available_tools);
});
