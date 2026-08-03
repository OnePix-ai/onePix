export interface DigitalHumanProductScriptPromptInput {
  readonly product_name: string;
  readonly user_direction: string;
}

export function digitalHumanProductScriptPrompt(
  input: DigitalHumanProductScriptPromptInput,
): string {
  return [
    "DIGITAL_HUMAN_PRODUCT_SCRIPT_V1",
    "Write concise spoken narration for a portrait product-promotion video.",
    `Product name (JSON): ${JSON.stringify(input.product_name)}`,
    `User direction (JSON): ${JSON.stringify(input.user_direction)}`,
    "Return narration text only. Do not add headings, labels, markdown, or diagnostics.",
  ].join("\n");
}
