import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseTokenPlanRealtimeProtocolEvidence,
} from "./realtime-protocol-audit.mjs";

export const TOKEN_PLAN_COMPLETION_REQUIRED_PATHS = Object.freeze([
  "apps/desktop/src/renderer/src/features/settings/ProviderAddForm.tsx",
  "apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx",
  "apps/desktop/src/renderer/src/features/tasks/AgentPlanningWorkspace.tsx",
  "apps/desktop/test/e2e/aliyun-token-plan-provider.e2e.test.ts",
  "apps/desktop/test/provider-settings-service.test.ts",
  "apps/desktop/test/provider-settings.test.tsx",
  "apps/desktop/test/token-plan-realtime-socket.test.ts",
  "docs/quality/aliyun-token-plan-completion.md",
  "docs/quality/aliyun-token-plan-realtime-protocol.json",
  "packages/model-ports/test/provider-contracts.test.ts",
  "packages/pipelines/test/transcription-pipeline.test.ts",
  "packages/provider-adapters/src/token-plan/asr-adapter.ts",
  "packages/provider-adapters/src/token-plan/catalog.ts",
  "packages/provider-adapters/src/dashscope/image-adapter.ts",
  "packages/provider-adapters/src/token-plan/managed-text-adapter.ts",
  "packages/provider-adapters/src/token-plan/realtime-adapter.ts",
  "packages/provider-adapters/src/token-plan/text-adapter.ts",
  "packages/provider-adapters/src/dashscope/video-adapter.ts",
  "packages/provider-adapters/src/tts/provider-codecs/dashscope-token-plan.ts",
  "packages/provider-adapters/src/token-plan/vision-adapter.ts",
  "packages/provider-adapters/test/token-plan-asr.test.ts",
  "packages/provider-adapters/test/token-plan-catalog.test.ts",
  "packages/provider-adapters/test/token-plan-image.test.ts",
  "packages/provider-adapters/test/token-plan-managed-text.test.ts",
  "packages/provider-adapters/test/token-plan-realtime.test.ts",
  "packages/provider-adapters/test/token-plan-responses-codec.test.ts",
  "packages/provider-adapters/test/token-plan-text.test.ts",
  "packages/provider-adapters/test/token-plan-tts.test.ts",
  "packages/provider-adapters/test/token-plan-video.test.ts",
  "packages/provider-adapters/test/token-plan-vision.test.ts",
  "apps/desktop/src/utility/provider/token-plan-realtime-socket.ts",
  "tests/e2e/token-plan-provider-create.electron.spec.ts",
  "scripts/verify-aliyun-token-plan-realtime.mjs",
]);

const EXPECTED_SCRIPTS = Object.freeze({
  "token-plan:foundation:gate": "node scripts/run-token-plan-completion-gate.mjs foundation",
  "token-plan:media-speech:gate": "node scripts/run-token-plan-completion-gate.mjs media-speech",
  "token-plan:gate": "node scripts/run-token-plan-completion-gate.mjs all",
});

export function auditTokenPlanCompletion(options) {
  const blockers = [];
  const existing = new Set(options?.existing_paths ?? []);
  if (TOKEN_PLAN_COMPLETION_REQUIRED_PATHS.some((path) => !existing.has(path))) {
    blockers.push("TOKEN_PLAN_COMPLETION_PATH_MISSING");
  }
  if (options?.catalog_route_valid !== true) {
    blockers.push("TOKEN_PLAN_COMPLETION_CATALOG_ROUTE_INVALID");
  }
  if (Object.entries(EXPECTED_SCRIPTS).some(([name, command]) =>
    options?.scripts?.[name] !== command
  ) ||
    typeof options?.scripts?.["token-plan:realtime:protocol:audit"] !== "string" ||
    typeof options?.scripts?.["token-plan:realtime:verify"] !== "string"
  ) blockers.push("TOKEN_PLAN_COMPLETION_SCRIPT_INVALID");
  if ((options?.sensitive_generated_paths?.length ?? 0) > 0) {
    blockers.push("TOKEN_PLAN_COMPLETION_GENERATED_SECRET");
  }
  const realtimeReviewed = options?.protocol_result === "verified" &&
    options?.realtime_model_verified === true &&
    options?.realtime_runtime_available === true;
  const realtimeEnabled = options?.protocol_result === "runtime-enabled" &&
    options?.realtime_model_verified === true &&
    options?.realtime_runtime_available === true;
  if (!realtimeReviewed && !realtimeEnabled) {
    blockers.push("TOKEN_PLAN_COMPLETION_REALTIME_MISMATCH");
  }
  return Object.freeze({
    blockers: Object.freeze(blockers),
    status: blockers.length > 0
      ? "FAIL"
      : realtimeReviewed
        ? "PASS_VERIFIED_REALTIME"
        : "PASS_RUNTIME_ENABLED_REALTIME",
  });
}

async function runAudit() {
  const repositoryRoot = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
  const packageJson = JSON.parse(await readFile(resolve(repositoryRoot, "package.json"), "utf8"));
  const existingPaths = [];
  for (const path of TOKEN_PLAN_COMPLETION_REQUIRED_PATHS) {
    try {
      if ((await stat(resolve(repositoryRoot, path))).isFile()) existingPaths.push(path);
    } catch {
      // The pure audit reports the single closed missing-path blocker.
    }
  }
  const evidence = parseTokenPlanRealtimeProtocolEvidence(JSON.parse(await readFile(
    resolve(repositoryRoot, "docs/quality/aliyun-token-plan-realtime-protocol.json"),
    "utf8",
  )));
  const generatedPaths = [
    "docs/quality/aliyun-token-plan-completion.md",
    "docs/quality/aliyun-token-plan-realtime-protocol.json",
  ];
  const sensitiveGeneratedPaths = [];
  for (const path of generatedPaths) {
    const source = await readFile(resolve(repositoryRoot, path), "utf8");
    if (
      /sk-sp-[A-Za-z0-9._-]{8,}|Authorization\s*[:=]\s*(?:Bearer|["'])|[?&](?:X-Amz-Signature|Signature|Expires)=|data:(?:audio|video)\//iu.test(source)
    ) sensitiveGeneratedPaths.push(path);
  }
  const { providerTemplateById } = await import("@onepix/provider-adapters");
  const template = providerTemplateById("aliyun-token-plan-personal");
  const catalogSource = await readFile(resolve(
    repositoryRoot,
    "packages/provider-adapters/src/token-plan/text-adapter.ts",
  ), "utf8");
  const catalogRouteValid =
    catalogSource.includes('path: "/compatible-mode/v1/models"') &&
    !catalogSource.includes('path: "/api/v1/models"');
  const providerDiscoversModels =
    template.model_catalog?.descriptor_source === "provider" &&
    template.model_catalog.mode === "refreshable";
  const result = auditTokenPlanCompletion({
    catalog_route_valid: catalogRouteValid,
    existing_paths: existingPaths,
    protocol_result: evidence.result,
    realtime_model_verified: providerDiscoversModels &&
      template.capabilities.includes("realtime-speech"),
    realtime_runtime_available: existingPaths.includes(
      "apps/desktop/src/utility/provider/token-plan-realtime-socket.ts",
    ),
    scripts: packageJson.scripts,
    sensitive_generated_paths: sensitiveGeneratedPaths,
  });
  if (result.blockers.length > 0) throw new Error(result.blockers.join("\n"));
  process.stdout.write(`Token Plan completion audit: ${result.status}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await runAudit();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "TOKEN_PLAN_COMPLETION_AUDIT_FAILED");
    process.exitCode = 1;
  }
}
