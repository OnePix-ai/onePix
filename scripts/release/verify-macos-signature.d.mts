export interface SignatureCommandResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

export type SignatureCommandRunner = (
  command: string,
  args: readonly string[],
  options?: { readonly timeoutMs: number },
) => Promise<SignatureCommandResult>;

export function runMacSignatureVerification(
  input: {
    readonly appPath: string;
    readonly artifactSha256: string;
    readonly certificateIdentity: string;
    readonly dmgPath: string;
    readonly entitlementsSha256: string;
    readonly executablePaths: readonly string[];
    readonly now?: () => Date;
    readonly target: "darwin-x64" | "darwin-arm64";
    readonly teamId: string;
  },
  dependencies: { readonly run: SignatureCommandRunner },
): Promise<Readonly<Record<string, unknown>>>;

export function assertMacArchiveParity(input: {
  readonly dmg: { readonly app_asar_sha256: string; readonly app_identity: string };
  readonly zip: { readonly app_asar_sha256: string; readonly app_identity: string };
}): "pass";
