import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import type { ProtocolHandler } from "../internal/main/protocols.js";
import { renderNative } from "./native.js";

// Only bound resources cross the worker boundary. No filesystem or network
// location from the template is ever passed to the native decoder.
const port = parentPort!;
const canvas = createRequire(import.meta.url)("./canvas.cjs") as typeof import("@napi-rs/canvas");
let counter = 0;
const pending = new Map<number, (value: Response) => void>();
port.on("message", ({id, status, headers, bytes}) => {
  const deliver = pending.get(id);
  pending.delete(id);
  if (deliver) deliver(new Response(bytes, {status, headers}));
});
const read: ProtocolHandler = ({ url, method = "GET" }) => new Promise(resolve => {
  const id = ++counter;
  pending.set(id, resolve);
  port.postMessage({ kind: "read", id, url, method });
});
try {
  const capture = await renderNative(workerData, read, new AbortController().signal, canvas);
  port.postMessage({ kind: "capture", capture }, [capture.png]);
} finally {
  port.close();
}
