import type { CreationDecisionV2 } from "@onepix/agent-contracts";
import { CreationToolReviewError, type CreationRunResult, type CreationStepFlow } from "@onepix/agent-execution";
import { runProductionConversation, ProductionReviewError, type ProductionReviewRequest, type ProductionTool } from "@onepix/dsh-integration";
import { CreationSessionError } from "@onepix/application";

export type ReviewProposal = (requestId: string, input: ProductionReviewRequest) => Promise<string>;

// The reviewer must see the complete local write, not just its first stat.
function reviewPayload(decision: CreationDecisionV2) {
  return JSON.stringify(decision.type === "command" && decision.source_batch ? {
    operation:"prepare_sources", files:decision.source_batch.files,
    per_file:["workspace.stat","workspace.import","creation.source.adopt"],
    on_success:"revise_document", assistant_message:decision.assistant_message,
  } : decision);
}

/**
 * Only the host owns the authorization, request id, payload and commit. A tool
 * receives an opaque one-use reference to the decision for this reservation.
 * The next model request is a fresh, measured projection of durable evidence.
 */
export async function driveConversation(flow: CreationStepFlow, model = "project", review?: ReviewProposal): Promise<CreationRunResult> {
  let step = await flow.next();
  if (step.done) return step.value;
  const initial = step.value;
  let pending: { name: string; request: string; callId: string; decision: CreationDecisionV2 } | undefined;
  const names = new Map<string, string>();
  const tools: ProductionTool[] = [];
  function register(name: string, description: string) {
    tools.push({
      name, description,
      parameters: { type: "object", properties: { request: { type: "string" }, ...(review ? {proposal: {type:"string"}} : {}) },
        required: review ? ["request","proposal"] : ["request"], additionalProperties: false },
      async execute(args, { callId, finish }) {
        if (step.done || !pending || pending.name !== name || pending.callId !== callId ||
            step.value.id !== pending.request || !args || typeof args !== "object" ||
            !("request" in args) || args.request !== pending.request ||
            review && (!("proposal" in args) || args.proposal !== reviewPayload(pending.decision))) {
          throw Error("creation_request_mismatch");
        }
        const { decision } = pending;
        pending = undefined;
        step = await flow.next(decision);
        if (step.done) {
          finish(step.value.status);
          return { status: step.value.status, reason: step.value.reason };
        }
        const receipt = step.value.observations?.at(-1);
        // Keep untrusted payloads in the measured host projection, not in a
        // second copy of the transcript. The next step sees the actual result.
        return receipt ? {
          operation: receipt.operation_id, status: receipt.status, tool: receipt.tool.id,
          disposition: receipt.disposition,
        } : { status: "continued" };
      },
    });
  }
  for (const { tool, description } of initial.tools) {
    const name = "operation_" + names.size + "_" + tool.id.replace(/[^a-z0-9_-]/giu, "_").slice(0, 40);
    names.set(JSON.stringify([tool.id, tool.version]), name);
    register(name, description);
  }
  register("prepare_sources", "Import and adopt the listed local workspace media, then update this work once");
  register("revise_document", "Apply a versioned change to this work");
  register("submit_review", "Submit the bound artifacts for review");
  register("check_admission", "Check a changed or unrecognized operation against the current policy");
  let reviewFailure: unknown;
  await runProductionConversation({
    sessionId: initial.id, model, prompt: initial.prompt, tools,
    ...(review ? {autoReview: async (input: ProductionReviewRequest) => {
      if (step.done) throw new ProductionReviewError("failed");
      const signal = step.value.signal ? AbortSignal.any([step.value.signal, input.signal]) : input.signal;
      try { return await review(step.value.id, {...input, signal}); }
      catch (error) { reviewFailure=error; throw error; }
    }} : {}),
    // Limits and cancellation belong to the journal, including across restarts.
    stepLimit: null,
    async complete() {
      if (pending) throw Error("creation_operation_unconfirmed");
      // A journal-authorized response repair has no tool effect. Request the
      // corrected decision before publishing a call to the DSH reviewer.
      while (!step.done) {
        let decision: CreationDecisionV2;
        let correlation: string | undefined;
        try { decision = await step.value.decide(id => { correlation = id; }); }
        catch (error) {
          step = await flow.throw(error);
          continue;
        }
        if (decision.type === "reply") {
          step = await flow.next(decision);
          continue;
        }
        const name = decision.type === "command"
          ? decision.source_batch ? "prepare_sources" : names.get(JSON.stringify([decision.tool.id, decision.tool.version])) ?? "check_admission"
          : decision.type;
        const request = step.value.id;
        const callId = correlation ? request + "_" + correlation : request;
        pending = { name, request, callId, decision };
        return {
          text: decision.assistant_message,
          calls: [{ name, id: callId, arguments: JSON.stringify({ request,
            ...(review ? { proposal: reviewPayload(decision) } : {}) }) }],
        };
      }
      return { text: step.value.status };
    },
  }).catch(async error => {
    if (!review || !(error instanceof ProductionReviewError) || step.done) throw error;
    step = await flow.throw(reviewFailure instanceof CreationToolReviewError ||
      reviewFailure instanceof CreationSessionError && reviewFailure.code === "BUDGET_EXCEEDED"
      ? reviewFailure : new CreationToolReviewError(error.outcome));
  });
  return completed(step);
}

function completed(step: IteratorResult<unknown, CreationRunResult>): CreationRunResult {
  if (!step.done) throw Error("creation_conversation_interrupted");
  return step.value;
}
