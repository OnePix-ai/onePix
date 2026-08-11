import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { canonicalProviderJson } from "@onepix/provider-adapters";
import { expect, test } from "vitest";

// @ts-expect-error Executable evidence policy intentionally has no declaration file.
import { parseProviderVerificationMediaSubject } from "../../scripts/quality/provider-verification/media-evidence.mjs";
import {
  executeLiveDashScopeVideo,
  type ProviderVerificationDashScopeVideoInput,
} from "./provider-verification-dashscope-runtime.js";

interface ProviderVerificationMediaRcEnvironment {
  readonly apiKey: string | undefined;
  readonly budgetApproved: boolean;
  readonly candidate: string;
  readonly subjectPath: string;
}

export function readProviderVerificationMediaRcEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
): ProviderVerificationMediaRcEnvironment | undefined {
  if (environment.ONEPIX_PROVIDER_VERIFICATION_MEDIA_RC !== "1") return undefined;
  const candidate = environment.ONEPIX_PROVIDER_VERIFICATION_CANDIDATE;
  const subject = environment.ONEPIX_PROVIDER_VERIFICATION_MEDIA_SUBJECT;
  if (
    typeof candidate !== "string" ||
    !/^[a-f0-9]{40}$/u.test(candidate) ||
    typeof subject !== "string" ||
    subject.length === 0 ||
    subject.includes("\0")
  ) throw new TypeError("ProviderVerification media RC environment is invalid");
  const apiKey = environment.ONEPIX_RC_DASHSCOPE_API_KEY;
  return Object.freeze({
    apiKey: typeof apiKey === "string" && apiKey.length > 0 ? apiKey : undefined,
    budgetApproved: environment.ONEPIX_PROVIDER_VERIFICATION_BUDGET_APPROVED === "1",
    candidate,
    subjectPath: resolve(subject),
  });
}

async function writeSafeSubjectAtomically(
  path: string,
  subject: unknown,
): Promise<void> {
  const parsed = parseProviderVerificationMediaSubject(subject);
  const parent = dirname(path);
  await mkdir(parent, { mode: 0o700, recursive: true });
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${canonicalProviderJson(parsed)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

const liveEnvironment = readProviderVerificationMediaRcEnvironment();

test.skipIf(liveEnvironment === undefined)(
  "runs one approved production DashScope video release candidate",
  async () => {
    if (liveEnvironment === undefined) {
      throw new Error("ProviderVerification media RC environment is unavailable");
    }
    const input: ProviderVerificationDashScopeVideoInput = {
      apiKey: liveEnvironment.apiKey,
      budgetApproved: liveEnvironment.budgetApproved,
      candidate: liveEnvironment.candidate,
      outputRoot: dirname(liveEnvironment.subjectPath),
      signal: AbortSignal.timeout(15 * 60_000),
    };
    const subject = await executeLiveDashScopeVideo(input);
    await writeSafeSubjectAtomically(liveEnvironment.subjectPath, subject);

    expect(subject.terminal_status).toBe(
      liveEnvironment.budgetApproved ? "PASSED" : "BUDGET_BLOCKED",
    );
    if (liveEnvironment.budgetApproved) {
      expect(subject).toMatchObject({ paid_operations: 1 });
    }
  },
  16 * 60_000,
);
