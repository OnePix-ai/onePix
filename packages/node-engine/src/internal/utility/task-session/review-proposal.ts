import {createHash} from "node:crypto";
import {CreationToolReviewError} from "@onepix/agent-execution";
import {textGenerationRequestSchema, type TextGenerationPort} from "@onepix/model-ports";
import type {CapabilitySelection} from "@onepix/domain";
import type {ReviewProposal} from "./conversation-driver.js";

interface ReviewBindings {
  selection: CapabilitySelection;
  text: TextGenerationPort | undefined;
  signal: AbortSignal;
  enabled(): Promise<boolean>;
  authorize(requestId: string): Promise<void>;
  reserve(callId: string, digest: string): Promise<void>;
}

const digest = (input: unknown) => createHash("sha256").update(JSON.stringify(input)).digest("hex");

/** The reviewer only receives DSH's policy and the scoped conversation. It
 * uses the pinned text route with no tools and the original session budget. */
export function createProposalReviewer(binding: ReviewBindings): ReviewProposal {
  return async (id, review) => {
    const signal = AbortSignal.any([binding.signal, review.signal]);
    signal.throwIfAborted();
    if (!await binding.enabled()) throw new CreationToolReviewError("disabled");
    const text = binding.text;
    if (!text) throw new CreationToolReviewError("failed");
    await binding.authorize(id);
    const identity = digest({purpose:"auto-review", id});
    const request = textGenerationRequestSchema.parse({
      task_id: "task_" + identity.slice(0,26),
      correlation_id: "correlation_" + identity.slice(0,26),
      selection: binding.selection,
      prompt: [review.system, ...review.messages].join("\n\n"),
      temperature: 0, max_output_tokens: 1024, response_format: "text",
    });
    signal.throwIfAborted();
    await binding.reserve("review_" + identity, digest(request));
    signal.throwIfAborted();
    const result = await text.generate(request, signal);
    signal.throwIfAborted();
    if (result.response_format !== "text") throw new CreationToolReviewError("failed");
    await binding.authorize(id);
    if (!await binding.enabled()) throw new CreationToolReviewError("disabled");
    return result.response;
  };
}
