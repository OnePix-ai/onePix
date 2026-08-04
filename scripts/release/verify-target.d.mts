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
    readonly target: "darwin-x64" | "darwin-arm64" | "win32-x64";
  },
  dependencies?: {
    readonly environment?: Readonly<Record<string, string | undefined>>;
    readonly platform?: NodeJS.Platform;
    readonly run?: SignatureCommandRunner;
  },
): Promise<Readonly<Record<string, unknown>>>;
