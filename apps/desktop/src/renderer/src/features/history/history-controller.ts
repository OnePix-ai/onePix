import {
  historyListQuerySchema,
  type HistoryListQueryV1,
} from "@onepix/contracts/history";

const FRAME_INCREMENT = 24;

type HistoryQueryUpdateFields = Omit<HistoryListQueryV1, "schema_version">;

export type HistoryQueryUpdate = {
  [Key in keyof HistoryQueryUpdateFields]?:
    | HistoryQueryUpdateFields[Key]
    | undefined;
};

export const DEFAULT_HISTORY_QUERY: HistoryListQueryV1 = Object.freeze(
  historyListQuerySchema.parse({
    page: 1,
    page_size: 20,
    schema_version: 1,
    sort: "created_desc",
  }),
);

export function commitHistoryQuery(
  current: HistoryListQueryV1,
  update: HistoryQueryUpdate,
): HistoryListQueryV1 {
  const candidate: Record<string, unknown> = { ...current };

  if (update.search !== undefined) {
    const normalizedSearch = [...update.search.trim()].slice(0, 128).join("");
    if (normalizedSearch.length === 0) delete candidate.search;
    else candidate.search = normalizedSearch;
  } else if ("search" in update) {
    delete candidate.search;
  }
  applyOptional(candidate, update, "pipeline_id");
  applyOptional(candidate, update, "status");
  applyRequired(candidate, update, "page_size");
  applyRequired(candidate, update, "sort");

  const queryChanged = ["page_size", "pipeline_id", "search", "sort", "status"]
    .some((key) => candidate[key] !== Reflect.get(current, key));
  if (queryChanged) {
    candidate.page = 1;
  } else if (update.page !== undefined) {
    candidate.page = update.page;
  }

  return Object.freeze(historyListQuerySchema.parse(candidate));
}

export class RequestGeneration {
  #generation = 0;

  begin(): number {
    return this.#advance();
  }

  invalidate(): void {
    this.#advance();
  }

  isCurrent(generation: number): boolean {
    return generation > 0 && generation === this.#generation;
  }

  #advance(): number {
    if (this.#generation === Number.MAX_SAFE_INTEGER) {
      throw new RangeError("History request generation exhausted");
    }
    this.#generation += 1;
    return this.#generation;
  }
}

export function nextFrameLimit(current: number, total: number): number {
  if (
    !Number.isSafeInteger(current) ||
    current < 0 ||
    !Number.isSafeInteger(total) ||
    total < 0
  ) {
    throw new TypeError("Invalid history frame limit");
  }
  return Math.min(total, current + FRAME_INCREMENT);
}

function applyOptional(
  candidate: Record<string, unknown>,
  update: HistoryQueryUpdate,
  key: "pipeline_id" | "status",
): void {
  if (!(key in update)) return;
  const value = update[key];
  if (value === undefined) delete candidate[key];
  else candidate[key] = value;
}

function applyRequired(
  candidate: Record<string, unknown>,
  update: HistoryQueryUpdate,
  key: "page_size" | "sort",
): void {
  const value = update[key];
  if (value !== undefined) candidate[key] = value;
}
