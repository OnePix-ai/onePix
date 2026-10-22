import "../../../../tests/support/configure-record-lease.js";
import { readAgentRecord, withAgentRecordLease, writeAgentRecord } from "../../src/agent-record-file.js";

const [root, mode = "hold"] = process.argv.slice(2);
if (!root) process.exit(2);
const namespace = "creation-journals-v2";
if (mode === "increment") {
  let index = 0, phase = "acquire";
  try { for (; index < 3; index += 1) {
    phase = "acquire";
    await withAgentRecordLease(root, namespace, "counter", async () => {
      phase = "read";
      const previous = await readAgentRecord(root, namespace, "counter", value => value as { id: string; value: number }, value => value.id);
      await new Promise(resolve => setTimeout(resolve, 10));
      phase = "write";
      await writeAgentRecord(root, namespace, "counter", { id: "counter", value: (previous?.value ?? 0) + 1 });
    });
  } } catch (error) {
    process.stderr.write(`${JSON.stringify({ iteration: index, phase })}\n`);
    throw error;
  }
  process.send?.({ phase: "completed" });
  process.disconnect();
} else {
  await withAgentRecordLease(root, namespace, "crash-owner", async () => {
    await writeAgentRecord(root, namespace, "crash-owner", { id: "crash-owner", value: "preserved" });
    process.send?.({ phase: "held", pid: process.pid });
    await new Promise<void>(() => process.on("message", () => undefined));
  });
}
