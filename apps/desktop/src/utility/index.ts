import { createHash } from "node:crypto";
import { isAbsolute, join, normalize } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { DefaultTaskCoordinator, type JsonValue } from "@onepix/application";
import type { UtilityEvent } from "@onepix/contracts";
import type { PipelineRequestV1 } from "@onepix/domain";
import { PipelineRegistry, PipelineRunner } from "@onepix/pipelines";
import {
  FsCheckpointStore,
  FsEventStore,
  FsTaskStore,
} from "@onepix/persistence";

import {
  createUtilityRuntime,
  createUtilityTaskEventPublisher,
  UtilityPipelineExecutionAdapter,
  type UtilityPort,
} from "./runtime.js";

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

const userDataRoot = process.argv[2];
if (
  userDataRoot === undefined ||
  !isAbsolute(userDataRoot) ||
  normalize(userDataRoot) !== userDataRoot ||
  userDataRoot.includes("\u0000")
) {
  throw new Error("Utility process started without a valid user-data root");
}

const clock = { now: () => new Date() };
const tasksRoot = join(userDataRoot, "onepix", "tasks");
const taskStore = new FsTaskStore(tasksRoot);
const checkpointStore = new FsCheckpointStore(tasksRoot);
const registry = new PipelineRegistry([]);
const execution = new UtilityPipelineExecutionAdapter({
  clock,
  createRunner: (observer) => {
    const runner = new PipelineRunner({
      checkpointStore,
      clock,
      pipelineEventSink: {
        emit: (event) => observer.onEvent({ event, kind: "pipeline" }),
      },
      requestHasher: {
        hash: async (request: PipelineRequestV1) =>
          createHash("sha256").update(canonicalJson(request)).digest("hex"),
      },
      sleeper: {
        sleep: async (delayMs, signal) => {
          await delay(delayMs, undefined, { signal });
        },
      },
      traceSink: {
        emit: (event) => observer.onEvent({ event, kind: "trace" }),
      },
    });
    return {
      run: async (request) => runner.run(
        request as Parameters<PipelineRunner["run"]>[0],
      ),
      resume: async (request) => runner.resume(
        request as Parameters<PipelineRunner["resume"]>[0],
      ),
    };
  },
  registry,
  services: Object.freeze({}),
  taskRuns: taskStore,
});
const coordinator = new DefaultTaskCoordinator({
  clock,
  eventJournal: new FsEventStore(tasksRoot),
  execution,
  publisher: createUtilityTaskEventPublisher(utilityPort, clock),
  taskStore,
});

createUtilityRuntime(utilityPort, clock, {
  coordinator,
  onShutdown: () => process.exit(0),
});

function canonicalJson(value: JsonValue | PipelineRequestV1): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((nested) => canonicalJson(nested)).join(",")}]`;
  }
  const object = value as Readonly<Record<string, JsonValue>>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key] as JsonValue)}`)
    .join(",")}}`;
}
