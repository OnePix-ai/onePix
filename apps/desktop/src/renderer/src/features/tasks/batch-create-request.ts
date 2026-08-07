import {
  desktopBatchCreateInputSchema,
  type DesktopBatchCreateInputV1,
} from "@onepix/contracts/batch";

export interface BatchCreateDraft {
  readonly narrationMaxWords: number;
  readonly narrationMinWords: number;
  readonly nScenes: number;
  readonly text: string;
  readonly titlePrefix: string;
  readonly visual: DesktopBatchCreateInputV1["configuration"]["visual"];
}

export function createBatchInput(
  draft: BatchCreateDraft,
): DesktopBatchCreateInputV1 {
  const titlePrefix = draft.titlePrefix.trim();
  const input = desktopBatchCreateInputSchema.parse({
    configuration: {
      n_scenes: draft.nScenes,
      narration_max_words: draft.narrationMaxWords,
      narration_min_words: draft.narrationMinWords,
      visual: { ...draft.visual },
    },
    schema_version: 1,
    ...(titlePrefix.length === 0 ? {} : { title_prefix: titlePrefix }),
    topics: draft.text
      .split(/\r?\n/u)
      .map((topic) => topic.trim())
      .filter((topic) => topic.length > 0),
  });
  return deepFreeze(input);
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
