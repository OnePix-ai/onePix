import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { build } from "esbuild";

interface ElectronFixtureResult {
  readonly fatal?: string | undefined;
}

interface ElectronFixtureWaitOptions {
  readonly diagnosticGraceMs?: number;
}

interface ElectronFixtureBundleOptions {
  readonly entryPath: string;
  readonly outputPath: string;
}

interface ProcessFailure {
  readonly stderr?: unknown;
  readonly stdout?: unknown;
}

type ResultEvent<T> =
  | { readonly kind: "result"; readonly result: T }
  | { readonly error: unknown; readonly kind: "result-error" };

interface LaunchEvent {
  readonly error?: unknown;
  readonly kind: "launch";
  readonly output?: unknown;
}

export async function bundleElectronFixture(
  options: ElectronFixtureBundleOptions,
): Promise<string> {
  if (!isAbsolute(options.entryPath) || !isAbsolute(options.outputPath)) {
    throw new TypeError("Electron fixture bundle paths must be absolute");
  }
  await mkdir(dirname(options.outputPath), { recursive: true });
  await build({
    bundle: true,
    entryPoints: [options.entryPath],
    external: ["electron"],
    format: "cjs",
    logLevel: "silent",
    outfile: options.outputPath,
    platform: "node",
    sourcemap: false,
    target: "node24",
  });
  return options.outputPath;
}

export async function awaitElectronFixture<T extends ElectronFixtureResult>(
  resultPromise: Promise<T>,
  launchPromise: Promise<unknown>,
  options: ElectronFixtureWaitOptions = {},
): Promise<T> {
  const diagnosticGraceMs = options.diagnosticGraceMs ?? 1_000;
  const result = resultPromise.then<ResultEvent<T>, ResultEvent<T>>(
    (value) => ({ kind: "result", result: value }),
    (error: unknown) => ({ error, kind: "result-error" }),
  );
  const launch = launchPromise.then<LaunchEvent, LaunchEvent>(
    (output) => ({ kind: "launch", output }),
    (error: unknown) => ({ error, kind: "launch" }),
  );
  const first = await Promise.race([result, launch]);

  if (first.kind === "result-error") {
    throw first.error;
  }
  if (first.kind === "result") {
    if (first.result.fatal !== undefined) {
      const settledLaunch = await Promise.race<LaunchEvent | undefined>([
        launch,
        Promise.resolve(undefined),
      ]);
      throw fixtureFatal(
        first.result.fatal,
        settledLaunch?.error ?? settledLaunch?.output,
      );
    }
    const launchEvent = await launch;
    if (launchEvent.error !== undefined) {
      throw launchFailure(launchEvent.error);
    }
    return first.result;
  }

  const diagnostic = await Promise.race([
    result,
    delay(diagnosticGraceMs).then(() => undefined),
  ]);
  if (diagnostic?.kind === "result") {
    if (diagnostic.result.fatal !== undefined) {
      throw fixtureFatal(
        diagnostic.result.fatal,
        first.error ?? first.output,
      );
    }
    if (first.error !== undefined) {
      throw launchFailure(first.error);
    }
    return diagnostic.result;
  }
  if (first.error !== undefined) {
    throw launchFailure(first.error);
  }
  if (diagnostic?.kind === "result-error") {
    throw diagnostic.error;
  }
  throw new Error(
    [
      "Electron fixture exited before writing a structured result",
      ...capturedProcessOutput(first.output),
    ].join("\n"),
  );
}

function fixtureFatal(fatal: string, processOutput?: unknown): Error {
  return new Error(
    [
      `Electron fixture fatal: ${fatal}`,
      ...capturedProcessOutput(processOutput),
    ].join("\n"),
  );
}

function launchFailure(error: unknown): unknown {
  const output = capturedProcessOutput(error);
  if (output.length === 0) {
    return error;
  }
  return new Error(
    [
      error instanceof Error ? error.message : String(error),
      ...output,
    ].join("\n"),
    { cause: error },
  );
}

function capturedProcessOutput(error: unknown): string[] {
  if (error === null || typeof error !== "object") {
    return [];
  }
  const failure = error as ProcessFailure;
  const output: string[] = [];
  for (const [label, value] of [
    ["stderr", failure.stderr],
    ["stdout", failure.stdout],
  ] as const) {
    if (typeof value === "string" && value.trim().length > 0) {
      output.push(`${label}:\n${value.trim()}`);
    }
  }
  return output;
}
