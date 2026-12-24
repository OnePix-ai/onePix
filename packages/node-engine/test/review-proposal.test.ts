import {expect,it} from "vitest";
import {CreationSessionError} from "@onepix/application";
import type {TextGenerationPort} from "@onepix/model-ports";
import {createProposalReviewer} from "../src/internal/utility/task-session/review-proposal.js";

it.each(["allowed","disabled","over budget","revoked","missing model"] as const)("uses the pinned reviewer only within the original authority and budget (%s)", async mode=>{
  const trace: string[] = [];
  const response = '{"risk":"low","decision":"allow"}';
  const text = {async generate(input) {
    expect(input.selection.model_id).toBe("pinned-model");
    expect(input.prompt).toContain("Current proposal");
    expect(input.response_format).toBe("text");
    trace.push("model");
    return {response,response_format:"text"} as never;
  }} satisfies TextGenerationPort;
  const review = createProposalReviewer({
    selection: {model_id:"pinned-model",provider_id:"fixture",profile_id:"provider_profile_"+"a".repeat(26)},
    text:mode==="missing model"?undefined:text,
    signal: new AbortController().signal,
    enabled:async()=>mode!=="disabled",
    authorize:async id=>{
      expect(id).toBe("first");
      if (mode==="revoked") throw Error("owner_changed");
    },
    reserve:async (callId,digest)=>{
      expect(callId).toMatch(/^review_[0-9a-f]{64}$/u);
      expect(digest).toMatch(/^[0-9a-f]{64}$/u);
      if (mode==="over budget") throw new CreationSessionError("BUDGET_EXCEEDED");
      trace.push("reserved");
    },
  });
  const result=review("first",{system:"Review policy",messages:["Current proposal"],signal:new AbortController().signal});
  if (mode==="allowed") {
    await expect(result).resolves.toBe(response);
    expect(trace).toEqual(["reserved","model"]);
  } else {
    await expect(result).rejects.toThrow();
    expect(trace).toEqual([]);
  }
});
