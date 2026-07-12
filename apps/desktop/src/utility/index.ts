import type { UtilityEvent } from "@onepix/contracts";

import { createUtilityRuntime, type UtilityPort } from "./runtime.js";

interface ElectronParentPort {
  off(event: "message", listener: (event: ParentPortMessage) => void): void;
  on(event: "message", listener: (event: ParentPortMessage) => void): void;
  postMessage(message: unknown): void;
}

interface ParentPortMessage {
  data: unknown;
}

const parentPort = (
  process as NodeJS.Process & { parentPort?: ElectronParentPort }
).parentPort;

if (parentPort === undefined) {
  throw new Error("Utility process started without a parent message port");
}

const utilityPort: UtilityPort = {
  onMessage(listener) {
    const handleMessage = (event: ParentPortMessage): void => listener(event.data);
    parentPort.on("message", handleMessage);
    return () => parentPort.off("message", handleMessage);
  },
  postMessage(message: UtilityEvent) {
    parentPort.postMessage(message);
  },
};

createUtilityRuntime(utilityPort, { now: () => new Date() }, {
  onShutdown: () => process.exit(0),
});
