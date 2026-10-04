import "../../../../tests/support/configure-record-lease.js";
import { FsProjectOutputIntentStore } from "../../src/project-output-intent-store.js";

import { writeAtomicCanonicalJsonIfAbsent } from "../../src/atomic-json.js";

const [mode, first, second, third] = process.argv.slice(2);

if (mode === "atomic-create-boundary" || mode === "atomic-create-boundary-before-sync") {
  if (first === undefined || second === undefined) process.exit(2);
  await writeAtomicCanonicalJsonIfAbsent(
    first,
    third ?? "authority.json",
    JSON.parse(second),
    undefined,
    { [mode === "atomic-create-boundary" ? "afterLink" : "afterLinkBeforeSync"]: async () => {
      process.send?.("linked");
      await new Promise<void>(() => undefined);
    } },
  );
  process.exit(3);
}

if (mode === "store") {
  if (first === undefined || second === undefined || third === undefined) process.exit(2);
  const command = second;
  const preparation = JSON.parse(third);
  const store = new FsProjectOutputIntentStore(first, {
    now: () => new Date(command === "retain"
      ? "2026-08-14T01:02:00.000Z"
      : command === "commit"
        ? "2026-08-14T01:01:00.000Z"
        : "2026-08-14T01:00:00.000Z"),
  });
  await new Promise<void>((resolve) => {
    process.once("message", (message) => {
      if (message === "start") resolve();
    });
    process.send?.("ready");
  });
  try {
    const result = command === "prepare"
      ? await store.prepare(preparation)
      : command === "commit"
        ? await store.markCommitted(preparation)
        : await store.markRetained(preparation);
    process.send?.({ result, status: "fulfilled" });
  } catch {
    process.send?.({ status: "rejected" });
  }
  process.disconnect?.();
}
