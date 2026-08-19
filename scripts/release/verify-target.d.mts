import type {
  SignatureCommandRunner,
} from "./verify-macos-signature.mjs";

export function runWindowsSignatureVerification(
  input: {
    readonly applicationPath: string;
    readonly artifactSha256: string;
    readonly certificateSubject: string;
    readonly certificateThumbprint: string;
    readonly ffmpegPath: string;
    readonly ffprobePath: string;
    readonly installerPath: string;
    readonly nativeFsGuardPath: string;
    readonly now?: () => Date;
    readonly verifierPath: string;
  },
  dependencies: { readonly run: SignatureCommandRunner },
): Promise<Readonly<Record<string, unknown>>>;

export function createNativeSignatureRunner(options?: {
  readonly environment?: Readonly<Record<string, string | undefined>>;
}): SignatureCommandRunner;

export function verifyReleaseTarget(
  input: Record<string, unknown> & {
    readonly target: "darwin-x64" | "darwin-arm64" | "win32-x64" | "linux-x64";
  },
  dependencies?: {
    readonly environment?: Readonly<Record<string, string | undefined>>;
    readonly platform?: NodeJS.Platform;
    readonly run?: SignatureCommandRunner;
  },
): Promise<Readonly<Record<string, unknown>>>;

export interface ReleaseTargetVerificationV1 {
  readonly artifact_sha256: Readonly<Record<string, string>>;
  readonly native_fs_guard: Readonly<{
    readonly byte_size: number;
    readonly helper_file: string;
    readonly manifest_file: string;
    readonly manifest_sha256: string;
    readonly protocol_version: "1.1";
    readonly sha256: string;
    readonly state: "verified";
    readonly target: "darwin-x64" | "darwin-arm64" | "win32-x64" | "linux-x64";
  }>;
  readonly native_observation: Readonly<Record<string, unknown>>;
  readonly notarization: Readonly<Record<string, unknown>>;
  readonly schema_version: 1;
  readonly signatures: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly target: "darwin-x64" | "darwin-arm64" | "win32-x64" | "linux-x64";
}

export function validateReleaseTargetVerification(
  value: unknown,
  options: { readonly releaseRoot: string },
): Promise<ReleaseTargetVerificationV1>;

export function createReleaseTargetVerificationFromRequest(
  value: unknown,
  dependencies?: {
    readonly entitlementsPath?: string;
    readonly environment?: Readonly<Record<string, string | undefined>>;
    readonly now?: () => Date;
    readonly platform?: NodeJS.Platform;
    readonly run?: SignatureCommandRunner;
    readonly verifierPath?: string;
  },
): Promise<ReleaseTargetVerificationV1>;

export function runReleaseTargetVerificationCli(
  args: readonly string[],
  dependencies?: {
    readonly entitlementsPath?: string;
    readonly environment?: Readonly<Record<string, string | undefined>>;
    readonly now?: () => Date;
    readonly platform?: NodeJS.Platform;
    readonly run?: SignatureCommandRunner;
    readonly stdout?: (value: string) => void;
    readonly verifierPath?: string;
  },
): Promise<ReleaseTargetVerificationV1>;
