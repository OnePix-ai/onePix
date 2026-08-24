import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const mode = process.argv[2] ?? "all";
if (!new Set(["all", "foundation", "media-speech"]).has(mode)) {
  throw new Error("TOKEN_PLAN_GATE_MODE_INVALID");
}

const foundationTests = [
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/provider-adapters/test/token-plan-catalog.test.ts",
  "packages/provider-adapters/test/token-plan-text.test.ts",
  "packages/provider-adapters/test/token-plan-vision.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-configuration-coordinator.test.ts",
  "apps/desktop/test/provider-form-state.test.ts",
  "apps/desktop/test/utility-provider-host.test.ts",
];
const mediaSpeechTests = [
  "packages/provider-adapters/test/token-plan-asr.test.ts",
  "packages/provider-adapters/test/token-plan-image.test.ts",
  "packages/provider-adapters/test/token-plan-media-parameters.test.ts",
  "packages/provider-adapters/test/token-plan-tts.test.ts",
  "packages/provider-adapters/test/tts-binding-catalog.test.ts",
  "packages/provider-adapters/test/tts-request-codecs.test.ts",
  "packages/provider-adapters/test/token-plan-video.test.ts",
  "packages/pipelines/test/transcription-pipeline.test.ts",
  "apps/desktop/test/direct-media-composition.test.ts",
  "apps/desktop/test/transcription-services.test.ts",
];
const completionTests = [
  "packages/provider-adapters/test/token-plan-managed-text.test.ts",
  "packages/provider-adapters/test/token-plan-realtime.test.ts",
  "packages/provider-adapters/test/token-plan-responses-codec.test.ts",
  "apps/desktop/test/e2e/aliyun-token-plan-provider.e2e.test.ts",
  "apps/desktop/test/provider-settings.test.tsx",
  "apps/desktop/test/token-plan-realtime-socket.test.ts",
  "apps/desktop/test/renderer/agent-planning-workspace.test.tsx",
  "apps/desktop/test/utility/agent-service.test.ts",
  "packages/contracts/test/agent.test.ts",
  "tests/contract/token-plan-completion-audit.test.ts",
  "tests/contract/token-plan-realtime-protocol-audit.test.ts",
];
const selectedTests = mode === "foundation"
  ? foundationTests
  : mode === "media-speech"
    ? mediaSpeechTests
    : [...foundationTests, ...mediaSpeechTests, ...completionTests];

run("completion audit", process.execPath, [
  "--experimental-transform-types",
  "--import",
  "./scripts/register-typescript-relative-loader.mjs",
  "scripts/quality/token-plan/completion-audit.mjs",
]);
run("realtime protocol audit", process.execPath, [
  "--experimental-transform-types",
  "--import",
  "./scripts/register-typescript-relative-loader.mjs",
  "scripts/quality/token-plan/realtime-protocol-audit.mjs",
]);
run("focused tests", process.execPath, [
  resolve(repositoryRoot, "node_modules/vitest/vitest.mjs"),
  "run",
  ...selectedTests,
]);
run("typecheck", process.execPath, [
  resolve(repositoryRoot, "node_modules/typescript/bin/tsc"),
  "-p",
  "tsconfig.json",
  "--noEmit",
  "--pretty",
  "false",
]);
run("diff check", "git", ["diff", "--check"]);
process.stdout.write(`Token Plan ${mode} gate: PASS\n`);

function run(label, command, args) {
  process.stdout.write(`Token Plan gate: ${label}\n`);
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    stdio: "inherit",
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`TOKEN_PLAN_GATE_PHASE_FAILED:${label}`);
  }
}
