import "../../../../tests/support/configure-record-lease.js";
import { readFile } from "node:fs/promises";
import { FileCompositionExecutionStore } from "../../src/composition-execution-store.js";

const [root, inputPath, phase] = process.argv.slice(2);
if (!root || !inputPath || !["prepared", "dispatched"].includes(phase ?? "")) process.exit(2);
const binding = JSON.parse(await readFile(inputPath, "utf8"));
const store = new FileCompositionExecutionStore(root);
await store.admit(binding);
const { attempt } = await store.reserve(binding, "composition");
if (phase === "dispatched") await store.claimDispatch(binding, "composition", attempt.correlation_id);
process.send?.(await store.get(binding));
// Remain alive until the parent simulates process death at the durable boundary.
process.on("message", () => undefined);
