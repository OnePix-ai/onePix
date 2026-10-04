import type { z } from "zod";
import type { ExactMediaTiming, exactMediaTimingSchema } from "../src/contracts/exact-timing.js";

// Checked by the repository typecheck; deliberately never invoked at runtime.
function readonlyTimingContract(value: ExactMediaTiming, parsed: z.output<typeof exactMediaTimingSchema>): void {
  // @ts-expect-error Exact inspection identity is readonly.
  value.stream_index = 2;
  // @ts-expect-error The source clock is readonly too.
  value.time_base!.numerator = 2;
  // @ts-expect-error Parsing must expose the same readonly identity.
  parsed.duration_ticks = "1";
  // @ts-expect-error Parsing must expose the same readonly nested source clock.
  parsed.time_base!.denominator = 1;
}
void readonlyTimingContract;
