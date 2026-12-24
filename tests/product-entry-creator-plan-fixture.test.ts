import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { parseCreationDecision } from "@onepix/agent-contracts";
import { creationContinuityReadiness, videoCreationDocumentSchema } from "@onepix/domain";
import { listenProductEntryPipelineModel } from "./e2e/fixtures/product-entry-pipeline-model.js";
import { compileCreationDocumentProposal, creationDocumentProposalSchema } from "../packages/agent-runtime/src/creation-document-proposal.js";

it("requests native planning only for a ready plan-review creation while retaining other controlled decisions", async () => {
  const parent = resolve("test-results/playwright"); await mkdir(parent, { recursive: true });
  const document = videoCreationDocumentSchema.parse({ schema_version: 2, work_kind: "video", id: "fixture_work", revision: 0,
    brief: { title: "Original creation", objective: "Keep current workflow choices", language: "en-US", output: { schema_version: 1, width: 1080, height: 1920, fps: { numerator: 30, denominator: 1 }, duration_frames: 90, duration_tolerance_frames: 0 } },
    resource_bindings: [], artifacts: [], shots: [], timeline: { clips: [] }, audio_tracks: [] });
  const root = await mkdtemp(join(parent, "creator-plan-fixture-")), options = { failCreation: false };
  const model = await listenProductEntryPipelineModel(join(root, "model.jsonl"), options);
  const envelope = (mode: string, message = "Create a silent video from the original request.") => ({
    capabilities: {}, current_user_request: { event_id: "entry-request", sequence: 0, text: message },
    conversation: [{ role: "user", text_ref: "current_user_request.text" }], current_document: document,
    trusted_state: { execution_policy: mode === "direct" ? { mode, submitted_input_revision: 0 } : { mode, approved_plan_revision: null }, current_stage: "brief" },
    evidence: { observations: [] as { tool: { id: string }; status: string }[] }, available_tools: [] as { tool: { id: string; version: string }; description: string }[],
  });
  const request = (value: ReturnType<typeof envelope>) => fetch(`${model.origin}/v1/chat/completions`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ content: `${JSON.stringify(value)}\n\n[OUTPUT_JSON_SCHEMA]` }] }) });
  const decision = async (value: ReturnType<typeof envelope>) => {
    const response = await request(value); expect(response.status).toBe(200);
    const wire = await response.json() as { choices: { message: { content: string } }[] };
    return parseCreationDecision(JSON.parse(wire.choices[0]!.message.content));
  };
  try {
    const goal = "Create a deterministic launch video.";
    const delegated = envelope("direct", goal);
    const selected = { ...delegated, trusted_state: { ...delegated.trusted_state, execution_selection: "agent" } };
    const proposed = await decision(selected);
    expect(proposed).toMatchObject({ type: "revise_document", execution_mode: "plan_review",
      document: { shots: [{ id: "brand_source", intent: goal }] } });
    const drafted = await decision(envelope("plan_review"));
    expect(drafted).not.toHaveProperty("execution_mode");
    expect(drafted).toMatchObject({ type: "revise_document", document: { id: document.id, revision: document.revision + 1,
      shots: [{ id: "brand_source", duration_frames: 90, candidates: [] }] } });
    if (drafted.type !== "revise_document" || drafted.document.work_kind !== "video") throw Error("Original video draft required");
    const proposal = creationDocumentProposalSchema(document).parse(drafted.document);
    expect(videoCreationDocumentSchema.parse(compileCreationDocumentProposal(document, proposal))).toEqual(drafted.document);
    expect(creationContinuityReadiness(drafted.document)).toEqual([]);
    expect(document.shots).toEqual([]);
    const ready = envelope("plan_review"); ready.current_document = drafted.document;
    expect(await decision(ready)).toMatchObject({ type: "reply", planning_intent: "ready" });

    const direct = envelope("direct"); direct.evidence.observations.push({ tool: { id: "pipeline.execute" }, status: "succeeded" });
    expect(await decision(direct)).toMatchObject({ type: "reply", assistant_message: "The original pipeline result is recorded." });
    expect(await decision(envelope("interactive"))).toMatchObject({ type: "submit_review", stage: "brief", document_revision: document.revision });

    const maintenance = envelope("plan_review", "Maintain the source resource and file during this rough-cut");
    maintenance.available_tools.push({ tool: { id: "workspace.write", version: "1.0.0" }, description: "Root ID: workspace_fixture. Default output directory: outputs/" },
      { tool: { id: "resources.knowledge.mutate", version: "1.0.0" }, description: "Original resource command" });
    const command = await decision(maintenance); expect(command).toMatchObject({ type: "command", tool: { id: "resources.knowledge.mutate" } });
    expect(command).not.toHaveProperty("planning_intent");

    options.failCreation = true;
    const failure = await request(envelope("plan_review")); expect(failure.status).toBe(400); await failure.arrayBuffer();
    expect(model.calls.map(call => call.operation)).toEqual(["PLAN_DRAFT", "PLAN_DRAFT", "PLAN_CONVERSATION", "AGENT_DIRECT_CONVERSATION", "INTERACTIVE_CONVERSATION", "ROUGH_CUT_MAINTENANCE"]);
  } finally { await model.close(); }
});
