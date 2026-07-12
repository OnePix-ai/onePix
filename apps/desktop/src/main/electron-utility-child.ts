import { isAbsolute, join, normalize } from "node:path";

import type { UtilityCommand } from "@onepix/contracts";

import type { UtilityChild } from "./utility-supervisor.js";

type ProcessListener = (...args: never[]) => void;

interface DrainableStream {
  resume(): unknown;
}

export interface ElectronUtilityProcess {
  kill(): boolean;
  off(event: "exit" | "message", listener: ProcessListener): unknown;
  on(event: "exit" | "message", listener: ProcessListener): unknown;
  postMessage(message: unknown): void;
  readonly stderr?: DrainableStream | null;
  readonly stdout?: DrainableStream | null;
}

export interface UtilityProcessForkAdapter {
  fork(
    modulePath: string,
    args: string[],
    options: { serviceName: string; stdio: "pipe" },
  ): ElectronUtilityProcess;
}

export function forkElectronUtilityChild(
  appRoot: string,
  utilityProcess: UtilityProcessForkAdapter,
): UtilityChild {
  if (
    !isAbsolute(appRoot) ||
    normalize(appRoot) !== appRoot ||
    appRoot.includes("\u0000")
  ) {
    throw new Error("Invalid application root");
  }
  const process = utilityProcess.fork(
    join(appRoot, "out", "main", "utility.js"),
    [],
    {
      serviceName: "onepix-utility",
      stdio: "pipe",
    },
  );
  process.stdout?.resume();
  process.stderr?.resume();

  return {
    kill(): boolean {
      return process.kill();
    },
    onExit(listener): () => void {
      const receive = ((code: number) => listener(code)) as ProcessListener;
      process.on("exit", receive);
      return listenerDisposer(process, "exit", receive);
    },
    onMessage(listener): () => void {
      const receive = ((value: unknown) => listener(value)) as ProcessListener;
      process.on("message", receive);
      return listenerDisposer(process, "message", receive);
    },
    postMessage(message: UtilityCommand): void {
      process.postMessage(message);
    },
  };
}

function listenerDisposer(
  process: ElectronUtilityProcess,
  event: "exit" | "message",
  listener: ProcessListener,
): () => void {
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    process.off(event, listener);
    active = false;
  };
}
