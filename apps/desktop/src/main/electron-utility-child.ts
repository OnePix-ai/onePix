import { workspaceBridgeCommandSchema, type WorkspaceBridgeCommand } from "../shared/workspace-bridge.js";
import { isAbsolute, join, normalize } from "node:path";
import nodeProcess from "node:process";

import {
  utilityCommandSchema,
  type UtilityCommand,
} from "@onepix/contracts";

import type { UtilityChild } from "./utility-supervisor.js";
import type {
  BrowserResearchBridgeCommand,
  CredentialBridgeCommand,
  ExternalSearchBridgeCommand,
  RenderBridgeCommand,
  UtilityTransferPort,
} from "./utility-supervisor.js";
import type { UtilityExecutionMode } from "../utility-execution-mode.js";
import { credentialBridgeCommandSchema } from "../shared/provider-credential-bridge.js";
import { browserResearchBridgeCommandSchema } from "../shared/browser-research-bridge.js";
import { externalSearchBridgeCommandSchema } from "../shared/external-search-bridge.js";
import {
  createOnePixUserDataLayoutFromRoot,
  onePixPathFlavorForPlatform,
} from "../shared/onepix-user-data-layout.js";

type ProcessListener = (...args: never[]) => void;

interface DrainableStream {
  resume(): unknown;
}

export interface ElectronUtilityProcess {
  kill(): boolean;
  off(event: "exit" | "message", listener: ProcessListener): unknown;
  on(event: "exit" | "message", listener: ProcessListener): unknown;
  postMessage(message: unknown, transfer?: UtilityTransferPort[]): void;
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
  onePixRoot: string,
  resourcesRoot: string,
  nativeFsGuardResourcesRoot: string,
  isPackaged: boolean,
  utilityProcess: UtilityProcessForkAdapter,
): UtilityChild {
  if (
    !isAbsolute(appRoot) ||
    normalize(appRoot) !== appRoot ||
    appRoot.includes("\u0000")
  ) {
    throw new Error("Invalid application root");
  }
  createOnePixUserDataLayoutFromRoot(
    onePixRoot,
    onePixPathFlavorForPlatform(nodeProcess.platform),
  );
  if (
    !isAbsolute(resourcesRoot) ||
    normalize(resourcesRoot) !== resourcesRoot ||
    resourcesRoot.includes("\u0000")
  ) {
    throw new Error("Invalid resources root");
  }
  if (
    !isAbsolute(nativeFsGuardResourcesRoot) ||
    normalize(nativeFsGuardResourcesRoot) !== nativeFsGuardResourcesRoot ||
    nativeFsGuardResourcesRoot.includes("\u0000")
  ) {
    throw new Error("Invalid native filesystem guard resources root");
  }
  if (typeof isPackaged !== "boolean") {
    throw new Error("Invalid Utility execution identity");
  }
  const executionMode: UtilityExecutionMode = isPackaged
    ? "packaged"
    : "development";
  const process = utilityProcess.fork(
    join(appRoot, "out", "main", "utility.js"),
    [onePixRoot, resourcesRoot, nativeFsGuardResourcesRoot, executionMode],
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
    transferWorkspacePort(command: WorkspaceBridgeCommand, port: UtilityTransferPort): void {
      const parsed = workspaceBridgeCommandSchema.parse(command); assertTransferPort(port, "workspace"); process.postMessage(parsed, [port]);
    },
    transferBrowserResearchPort(
      command: BrowserResearchBridgeCommand,
      port: UtilityTransferPort,
    ): void {
      const parsed = browserResearchBridgeCommandSchema.parse(command);
      assertTransferPort(port, "browser research");
      process.postMessage(parsed, [port]);
    },
    transferCredentialPort(
      command: CredentialBridgeCommand,
      port: UtilityTransferPort,
    ): void {
      const parsed = credentialBridgeCommandSchema.parse(command);
      assertTransferPort(port, "credential");
      process.postMessage(parsed, [port]);
    },
    transferExternalSearchPort(
      command: ExternalSearchBridgeCommand,
      port: UtilityTransferPort,
    ): void {
      const parsed = externalSearchBridgeCommandSchema.parse(command);
      assertTransferPort(port, "external search");
      process.postMessage(parsed, [port]);
    },
    transferRenderPort(
      command: RenderBridgeCommand,
      port: UtilityTransferPort,
    ): void {
      const parsed = utilityCommandSchema.parse(command);
      if (parsed.type !== "render.bridge") {
        throw new Error("Expected render.bridge command");
      }
      assertTransferPort(port, "render");
      process.postMessage(parsed, [port]);
    },
  };
}

function assertTransferPort(
  port: UtilityTransferPort,
  purpose: "browser research" | "credential" | "external search" | "render" | "workspace",
): void {
  if (port === null || typeof port !== "object" || Array.isArray(port)) {
    throw new Error(`Invalid ${purpose} bridge port`);
  }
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
