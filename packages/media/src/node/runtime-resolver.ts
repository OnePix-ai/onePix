import { isAbsolute, join } from "node:path";

import {
  assertRuntimeTarget,
  FfmpegRuntimeError,
  loadFfmpegRuntimeManifest,
  type FfmpegRuntimeManifestRecord,
  type RuntimeProvider,
  type RuntimeTarget,
} from "./runtime-manifest.js";
import {
  verifyFfmpegRuntime,
  type RuntimeVerificationInput,
  type RuntimeVerificationProbes,
  type VerifiedFfmpegRuntime,
} from "./runtime-verifier.js";

interface FfmpegRuntimeResolveBase {
  readonly arch?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly manifestPath?: string;
  readonly platform?: NodeJS.Platform;
  readonly target?: string;
}

export type FfmpegRuntimeResolveContext = FfmpegRuntimeResolveBase & (
  | {
    readonly isPackaged: true;
    readonly repositoryRoot?: never;
    readonly resourcesPath?: string;
  }
  | {
    readonly isPackaged: false;
    readonly repositoryRoot: string;
    readonly resourcesPath?: never;
  }
);

export interface FfmpegRuntimeResolverDependencies {
  readonly loadManifestRecord?: (
    manifestPath: string,
    target: RuntimeTarget,
  ) => Promise<FfmpegRuntimeManifestRecord>;
  readonly verificationProbes?: RuntimeVerificationProbes;
  readonly verify?: (
    input: RuntimeVerificationInput,
    probes?: RuntimeVerificationProbes,
  ) => Promise<VerifiedFfmpegRuntime>;
}

export class FfmpegRuntimeResolver {
  readonly #loadManifestRecord: NonNullable<
    FfmpegRuntimeResolverDependencies["loadManifestRecord"]
  >;
  readonly #verificationProbes: RuntimeVerificationProbes | undefined;
  readonly #verify: NonNullable<FfmpegRuntimeResolverDependencies["verify"]>;

  constructor(dependencies: FfmpegRuntimeResolverDependencies = {}) {
    this.#loadManifestRecord =
      dependencies.loadManifestRecord ?? loadFfmpegRuntimeManifest;
    this.#verificationProbes = dependencies.verificationProbes;
    this.#verify = dependencies.verify ?? verifyFfmpegRuntime;
  }

  async resolve(
    context: FfmpegRuntimeResolveContext,
  ): Promise<VerifiedFfmpegRuntime> {
    const targetName =
      context.target ??
      `${context.platform ?? process.platform}-${context.arch ?? process.arch}`;
    assertRuntimeTarget(targetName);
    const target = targetName;
    const resolution = resolveCandidate(context, target);
    const manifest = await this.#loadManifestRecord(
      context.isPackaged
        ? resolution.manifestPath
        : (context.manifestPath ?? resolution.manifestPath),
      target,
    );
    return this.#verify(
      {
        ffmpegPath: resolution.ffmpegPath,
        ffprobePath: resolution.ffprobePath,
        manifest,
        provider: resolution.provider,
        runtimeRoot: resolution.runtimeRoot,
        target,
      },
      this.#verificationProbes,
    );
  }
}

interface ResolvedCandidate {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
  readonly manifestPath: string;
  readonly provider: RuntimeProvider;
  readonly runtimeRoot: string | null;
}

function resolveCandidate(
  context: FfmpegRuntimeResolveContext,
  target: RuntimeTarget,
): ResolvedCandidate {
  if (context.isPackaged) {
    const resourcesPath =
      context.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath === undefined || !isAbsolute(resourcesPath)) {
      throw new FfmpegRuntimeError(
        "FFMPEG_RUNTIME_CONTEXT_INVALID",
        "The packaged media runtime root is invalid",
        { provider: "packaged", target },
      );
    }
    const runtimeRoot = join(resourcesPath, "ffmpeg");
    return {
      ffmpegPath: join(runtimeRoot, executableName(target, "ffmpeg")),
      ffprobePath: join(runtimeRoot, executableName(target, "ffprobe")),
      manifestPath: join(runtimeRoot, "manifest.json"),
      provider: "packaged",
      runtimeRoot,
    };
  }

  const repositoryRoot = context.repositoryRoot;
  if (typeof repositoryRoot !== "string" || !isAbsolute(repositoryRoot)) {
    throw new FfmpegRuntimeError(
      "FFMPEG_RUNTIME_CONTEXT_INVALID",
      "The development media runtime root is invalid",
      { target },
    );
  }
  const env = context.env ?? process.env;
  const ffmpegOverride = env.ONEPIX_DEV_FFMPEG;
  const ffprobeOverride = env.ONEPIX_DEV_FFPROBE;
  const hasAnyOverride =
    ffmpegOverride !== undefined || ffprobeOverride !== undefined;
  const hasValidOverrides =
    ffmpegOverride !== undefined &&
    ffprobeOverride !== undefined &&
    isAbsolute(ffmpegOverride) &&
    isAbsolute(ffprobeOverride);
  const manifestPath = join(
    repositoryRoot,
    "resources",
    "runtime",
    "ffmpeg",
    "manifest.json",
  );
  if (hasAnyOverride) {
    if (!hasValidOverrides) {
      throw new FfmpegRuntimeError(
        "FFMPEG_RUNTIME_OVERRIDE_INVALID",
        "Development media runtime overrides must be an absolute executable pair",
        { provider: "development-override", target },
      );
    }
    return {
      ffmpegPath: ffmpegOverride,
      ffprobePath: ffprobeOverride,
      manifestPath,
      provider: "development-override",
      runtimeRoot: null,
    };
  }

  const runtimeRoot = join(repositoryRoot, ".cache", "ffmpeg", target);
  return {
    ffmpegPath: join(runtimeRoot, executableName(target, "ffmpeg")),
    ffprobePath: join(runtimeRoot, executableName(target, "ffprobe")),
    manifestPath,
    provider: "development-cache",
    runtimeRoot,
  };
}

function executableName(
  target: RuntimeTarget,
  executable: "ffmpeg" | "ffprobe",
): string {
  return target === "win32-x64" ? `${executable}.exe` : executable;
}
