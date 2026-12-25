import { parentPort, workerData } from "node:worker_threads";
import { openDictation } from "./index.js";

type Request = { id: number } & (
  | { action: "prepare" | "cancel" | "status" | "close" }
  | { action: "transcribe"; audio: Uint8Array }
);

if (!parentPort || typeof workerData !== "string") throw Error("voice_host_invalid");
const port = parentPort;
const runtime = await openDictation(workerData);

// Control messages must stay responsive while preparation or inference runs.
port.on("message", async (request: Request) => {
  const { id, action } = request;
  try {
    if (action === "close") {
      await runtime.close();
      port.postMessage({ id, value: { status: "disabled" } });
      return;
    }
    if (action === "prepare") await runtime.prepare();
    if (action === "cancel") await runtime.cancel();
    const status = runtime.status();
    const value = action === "transcribe" && status === "ready"
      ? { status, text: await runtime.transcribe(request.audio) }
      : { status };
    port.postMessage({ id, value });
  } catch {
    port.postMessage({ id, failed: true });
  } finally {
    if (action === "close") port.close();
  }
});
