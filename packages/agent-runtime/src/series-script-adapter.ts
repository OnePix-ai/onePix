import {
  seriesScriptModelInputSchema,
  seriesScriptModelResultSchema,
  type SeriesScriptModelInputV1,
} from "@onepix/agent-contracts";
import { generatedSeriesScriptProposalSchema, type ScreenplayV1 } from "@onepix/domain";
import {
  textGenerationRequestSchema,
  textGenerationResultSchema,
  type TextGenerationPort,
  type TextGenerationRequest,
  type TextReasoningMode,
} from "@onepix/model-ports";

const digest = async (text: string) => Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
).map(byte => byte.toString(16).padStart(2, "0")).join("");

type AuthoredEvidence = ReturnType<typeof generatedSeriesScriptProposalSchema.parse>["changes"][number]["evidence"];

function splitsSurrogatePair(text: string, offset: number): boolean {
  return offset > 0 && offset < text.length &&
    /[\uD800-\uDBFF]/u.test(text[offset - 1]!) && /[\uDC00-\uDFFF]/u.test(text[offset]!);
}

function bindEvidence(screenplay: ScreenplayV1, evidence: AuthoredEvidence) {
  const scene = screenplay.scenes.find(row => row.scene_id === evidence.scene_id);
  const text = evidence.kind === "action" ? scene?.action
    : scene?.utterances.find(row => row.utterance_id === evidence.utterance_id)?.text;
  if (text === undefined) throw Error("series_script_evidence_quote");

  const start = text.indexOf(evidence.quote);
  const end = start + evidence.quote.length;
  if (start < 0 || text.indexOf(evidence.quote, start + 1) !== -1 ||
      splitsSurrogatePair(text, start) || splitsSurrogatePair(text, end)) {
    throw Error("series_script_evidence_quote");
  }
  return { ...evidence, start, end };
}

/** The original accounted text port receives exactly the admitted UTF-8 body. */
export class BoundedSeriesScriptAdapter {
  private readonly options: {
    task_id: string;
    selection: TextGenerationRequest["selection"];
    max_output_tokens: number;
    reasoning_mode?: TextReasoningMode;
    text: TextGenerationPort;
  };

  constructor(options: BoundedSeriesScriptAdapter["options"]) {
    this.options = options;
  }

  async prepare(raw: SeriesScriptModelInputV1, signal: AbortSignal) {
    const input = seriesScriptModelInputSchema.parse(raw);
    signal.throwIfAborted();
    if (new TextEncoder().encode(input.body).length > input.max_input_bytes || await digest(input.body) !== input.body_digest) {
      throw Error("series_script_body_digest");
    }
    const request = textGenerationRequestSchema.parse({
      task_id: this.options.task_id,
      selection: this.options.selection,
      correlation_id: `correlation_${(await digest(JSON.stringify([input.input_digest, input.episode_id, input.body_digest]))).slice(0, 26)}`,
      prompt: input.body,
      max_output_tokens: this.options.max_output_tokens,
      response_format: "json",
      temperature: 0,
      reasoning: { schema_version: 1, mode: this.options.reasoning_mode ?? "auto", effort: "high" },
    });
    const result = textGenerationResultSchema.parse(await this.options.text.generate(request, signal));
    signal.throwIfAborted();
    if (result.response_format !== "json") throw Error("series_script_json_required");

    const generated = generatedSeriesScriptProposalSchema.parse(result.response);
    const screenplay = seriesScriptModelResultSchema.shape.screenplay.parse(generated.screenplay);
    return seriesScriptModelResultSchema.parse({
      screenplay,
      requires: generated.requires,
      changes: generated.changes.map(change => ({ ...change, evidence: bindEvidence(screenplay, change.evidence) })),
    });
  }
}
