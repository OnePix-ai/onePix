import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import {
  assertReleaseHardeningDispatchPolicy,
  assertReleaseHardeningWorkflowPolicy,
} from "../../scripts/quality/release-hardening/aggregate-audit.mjs";

const workflowPath = resolve(
  import.meta.dirname,
  "../../.github/workflows/desktop-build.yml",
);
const legacyProjectName = ["Pixelle", "Video"].join("-");
const legacyEnvironmentName = ["PIXELLE", "REFERENCE", "ROOT"].join("_");
const legacySiblingPath = `../${legacyProjectName}`;

async function workflow(): Promise<Record<string, any>> {
  return parse(await readFile(workflowPath, "utf8"), {
    uniqueKeys: true,
  }) as Record<string, any>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

const protectedDispatchInputs = {
  approve_paid_media_smoke: {
    default: false,
    description: "Approve one paid DashScope video release-candidate smoke",
    required: true,
    type: "boolean",
  },
  approve_signing_distribution: {
    default: false,
    description: "Confirm this exact candidate is legally approved for public distribution",
    required: true,
    type: "boolean",
  },
  candidate_sha: {
    description: "Exact main-branch commit SHA approved for public distribution",
    required: true,
    type: "string",
  },
  channel: {
    description: "Release channel (rc or stable)",
    required: true,
    type: "string",
  },
  version: {
    description: "Semantic version for this release",
    required: true,
    type: "string",
  },
} as const;

function checkoutStep() {
  return {
    uses: "actions/checkout@" + "d".repeat(40),
    with: { "persist-credentials": false },
  };
}

const reviewedWorkflow = await workflow();

function validWorkflow(): Record<string, any> {
  return clone(reviewedWorkflow);
}

function namedStep(
  candidate: Record<string, any>,
  jobId: string,
  name: string,
): Record<string, any> {
  const step = candidate.jobs[jobId].steps.find(
    (entry: Record<string, any>) => entry.name === name,
  );
  if (step === undefined) throw new Error(`Missing test step ${jobId}:${name}`);
  return step;
}

describe("ReleaseHardening protected desktop workflow", () => {
  it("parses the live workflow with unique mappings and one run field per step", async () => {
    const parsed = await workflow();
    for (const job of Object.values(parsed.jobs) as Array<{ steps: Array<Record<string, unknown>> }>) {
      for (const step of job.steps) {
        expect(Object.keys(step).filter((key) => key === "run")).toHaveLength(
          step.run === undefined ? 0 : 1,
        );
      }
    }
  });

  it("has one protected dispatch and five consolidated job responsibilities", async () => {
    const parsed = await workflow();
    expect(() => assertReleaseHardeningWorkflowPolicy(parsed)).not.toThrow();
    expect(Object.keys(parsed.jobs)).toEqual([
      "local-audit",
      "package-target",
      "real-media",
      "aggregate-audit",
      "publish",
    ]);
  });

  it("seals the complete metadata for every protected dispatch input", async () => {
    const parsed = await workflow();
    expect(parsed.on.workflow_dispatch.inputs).toEqual(protectedDispatchInputs);

    const mutations: Array<(candidate: Record<string, any>) => void> = [
      (candidate) => {
        candidate.on.workflow_dispatch.inputs.approve_paid_media_smoke.type = "string";
      },
      (candidate) => {
        delete candidate.on.workflow_dispatch.inputs.approve_signing_distribution.description;
      },
      (candidate) => {
        candidate.on.workflow_dispatch.inputs.candidate_sha.description = "Any commit";
      },
      (candidate) => {
        candidate.on.workflow_dispatch.inputs.channel.required = false;
      },
      (candidate) => {
        candidate.on.workflow_dispatch.inputs.version.default = "0.1.0";
      },
    ];
    for (const mutate of mutations) {
      const candidate = clone(parsed);
      mutate(candidate);
      expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(/dispatch inputs/iu);
    }
  });

  it.each([
    {
      label: "root run defaults",
      mutate: (candidate: Record<string, any>) => {
        candidate.defaults = { run: { shell: "bash" } };
      },
    },
    {
      label: "job run defaults",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["package-target"].defaults = { run: { shell: "pwsh" } };
      },
    },
    {
      label: "job environment variables",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["real-media"].env = { PATH: "/tmp/unreviewed" };
      },
    },
    {
      label: "matrix runner binding",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["package-target"]["runs-on"] = "ubuntu-24.04";
      },
    },
    {
      label: "disabled aggregate condition",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["aggregate-audit"].if = "${{ always() && false }}";
      },
    },
    {
      label: "root concurrency",
      mutate: (candidate: Record<string, any>) => {
        candidate.concurrency = "unreviewed-release-group";
      },
    },
    {
      label: "job container",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["aggregate-audit"].container = "node:24";
      },
    },
    {
      label: "job services",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["aggregate-audit"].services = {
          cache: { image: "redis:7" },
        };
      },
    },
    {
      label: "changed job timeout",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["local-audit"]["timeout-minutes"] = 361;
      },
    },
    {
      label: "missing job timeout",
      mutate: (candidate: Record<string, any>) => {
        delete candidate.jobs.publish["timeout-minutes"];
      },
    },
  ])("rejects execution-context drift: $label", ({ mutate }) => {
    const candidate = validWorkflow();
    mutate(candidate);

    expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
      /context|contract|execution|workflow/iu,
    );
  });

  it("rejects forbidden checkout, legacy environment, symlink, and inert gate mutations", async () => {
    const parsed = await workflow();
    const mutations: Array<{
      readonly label: string;
      readonly mutate: (candidate: Record<string, any>) => void;
    }> = [
      {
        label: "extra checkout",
        mutate: (candidate) => candidate.jobs["local-audit"].steps.push(checkoutStep()),
      },
      {
        label: "checkout repository override",
        mutate: (candidate) => {
          candidate.jobs["package-target"].steps
            .find((step: Record<string, any>) => step.uses?.startsWith("actions/checkout@"))
            .with.repository = `ATH-MaaS/${legacyProjectName}`;
        },
      },
      {
        label: "legacy root environment",
        mutate: (candidate) => {
          candidate.env[legacyEnvironmentName] = legacySiblingPath;
        },
      },
      {
        label: "legacy step environment",
        mutate: (candidate) => {
          candidate.jobs["real-media"].steps[0].env = {
            [legacyEnvironmentName]: legacySiblingPath,
          };
        },
      },
      ...[
        "ln --symbolic source target",
        "command /bin/ln -sf source target",
        "/usr/bin/env /bin/ln -snf source target",
        "sh -c 'ln --symbolic source target'",
      ].map((run) => ({
        label: `symlink command ${run}`,
        mutate: (candidate: Record<string, any>) => {
          candidate.jobs["local-audit"].steps.push({ run });
        },
      })),
      {
        label: "comment-only local gates",
        mutate: (candidate) => {
          candidate.jobs["local-audit"].steps
            .find((step: Record<string, any>) => step.run?.includes("release-hardening:gate"))
            .run = "true # pnpm release-hardening:gate && pnpm release-hardening:audit";
        },
      },
    ];
    for (const { label, mutate } of mutations) {
      const candidate = clone(parsed);
      mutate(candidate);
      expect(() => assertReleaseHardeningWorkflowPolicy(candidate), label).toThrow(
        /checkout|legacy|environment|link|symlink|local.*gate|audit/iu,
      );
    }

    const commentsOnly = validWorkflow();
    commentsOnly.jobs["local-audit"].steps.push({
      run: "# ln --symbolic source target",
    });
    expect(() => assertReleaseHardeningWorkflowPolicy(commentsOnly)).not.toThrow();
  });

  it("rejects wrapped cross-platform links and comment-only protected lanes", () => {
    const mutations: Array<{
      readonly label: string;
      readonly mutate: (candidate: Record<string, any>) => void;
    }> = [
      ...[
        "env sh -c 'ln -s source target'",
        "FLAG=1 /bin/ln -s source target",
        "pwsh -Command 'New-Item -ItemType SymbolicLink -Path target -Target source'",
        "cmd /c mklink target source",
      ].map((run) => ({
        label: `wrapped cross-platform symlink ${run}`,
        mutate: (candidate: Record<string, any>) => {
          candidate.jobs["local-audit"].steps.push({ run });
        },
      })),
      {
        label: "comment-only package lane",
        mutate: (candidate) => {
          for (const step of candidate.jobs["package-target"].steps) {
            if (typeof step.run === "string") {
              step.run = step.run.split("\n").map((line: string) =>
                `true # ${line}`
              ).join("\n");
            }
          }
        },
      },
      {
        label: "comment-only aggregate lane",
        mutate: (candidate) => {
          const step = candidate.jobs["aggregate-audit"].steps
            .find((entry: Record<string, any>) => entry.run?.includes("attestation verify"));
          step.run = step.run.split("\n").map((line: string) =>
            `true # ${line}`
          ).join("\n");
        },
      },
      {
        label: "comment-only publish lane",
        mutate: (candidate) => {
          const step = candidate.jobs.publish.steps
            .find((entry: Record<string, any>) => entry.run?.includes("verify-publication"));
          step.run = step.run.split("\n").map((line: string) =>
            `true # ${line}`
          ).join("\n");
        },
      },
    ];

    for (const { label, mutate } of mutations) {
      const candidate = validWorkflow();
      mutate(candidate);
      expect(() => assertReleaseHardeningWorkflowPolicy(candidate), label).toThrow(
        /link|symlink|package|aggregate|publication|verify|release/iu,
      );
    }
  });

  it("fails closed on split payloads, wrapper operands, unknown options, and ambiguous quotes", () => {
    const runs = [
      "env -S 'sh -c \"ln -s source target\"'",
      "nice -n 5 /bin/ln -s source target",
      "env --mystery operand /bin/ln -s source target",
      "echo 'unterminated",
    ];

    for (const run of runs) {
      const candidate = validWorkflow();
      candidate.jobs["local-audit"].steps.push({ run });
      expect(() => assertReleaseHardeningWorkflowPolicy(candidate), run).toThrow(
        /command|link|shell|syntax|wrapper/iu,
      );
    }
  });

  it("rejects active command substitution inside double quotes", () => {
    const candidate = validWorkflow();
    candidate.jobs["local-audit"].steps.push({
      run: 'echo "$(ln -s source target)"',
    });

    expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
      /command|link|shell|syntax|workflow/iu,
    );
  });

  it("rejects trailing POSIX shell operands that control positional execution", () => {
    const candidate = validWorkflow();
    candidate.jobs["local-audit"].steps.push({
      run: `sh -c '$0 "$@"' /bin/ln -s source target`,
    });

    expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
      /command|link|shell|syntax|workflow/iu,
    );
  });

  it("rejects unreviewed pinned action steps", () => {
    const candidate = validWorkflow();
    candidate.jobs["local-audit"].steps.splice(1, 0, {
      uses: `attacker/unreviewed-action@${"f".repeat(40)}`,
    });

    expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
      /action|command|step|workflow/iu,
    );
  });

  it("rejects active PowerShell directives that resemble comments", () => {
    const candidate = validWorkflow();
    const step = namedStep(candidate, "package-target", "Install dependencies");
    step.run = `#Requires -Version 99\n${step.run}`;

    expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
      /command|directive|step|workflow/iu,
    );
  });

  it.each([
    {
      label: "expression comment inside a reviewed run",
      mutate: (candidate: Record<string, any>) => {
        const step = namedStep(candidate, "local-audit", "Enable pnpm");
        step.run = "# ${{ inputs.version }}\n" + step.run;
      },
    },
    {
      label: "standalone expression comment",
      mutate: (candidate: Record<string, any>) => {
        candidate.jobs["local-audit"].steps.push({
          run: "#${{ inputs.candidate_sha }}",
        });
      },
    },
  ])("rejects non-inert GitHub expression comments: $label", ({ mutate }) => {
    const candidate = validWorkflow();
    mutate(candidate);

    expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
      /comment|contract|directive|workflow/iu,
    );
  });

  it("binds protected Node commands to the true script execution position", () => {
    const mutations: Array<(candidate: Record<string, any>) => void> = [
      (candidate) => {
        const step = namedStep(
          candidate,
          "package-target",
          "Verify target and collect lifecycle evidence",
        );
        step.run = step.run.replace(
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/lifecycle.mjs",
          "node --check scripts/quality/release-hardening/lifecycle.mjs",
        );
      },
      (candidate) => {
        const step = namedStep(
          candidate,
          "aggregate-audit",
          "Verify attestations and create aggregate",
        );
        step.run = step.run.replace(
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/aggregate-audit.mjs create",
          "node --check scripts/quality/release-hardening/aggregate-audit.mjs create",
        );
      },
      (candidate) => {
        const step = namedStep(candidate, "publish", "Verify and publish");
        step.run = step.run.replace(
          "node --import ./scripts/register-typescript-relative-loader.mjs scripts/quality/release-hardening/trusted-evidence.mjs verify-publication",
          "node --eval 'process.exit(0)' scripts/quality/release-hardening/trusted-evidence.mjs verify-publication",
        );
      },
    ];

    for (const mutate of mutations) {
      const candidate = validWorkflow();
      mutate(candidate);
      expect(() => assertReleaseHardeningWorkflowPolicy(candidate)).toThrow(
        /package|aggregate|publication|evidence|verify|command/iu,
      );
    }
  });

  it("requires the exact four-target matrix and protected environment", async () => {
    const parsed = validWorkflow();
    const missing = clone(parsed);
    missing.jobs["package-target"].strategy.matrix.include.pop();
    expect(() => assertReleaseHardeningWorkflowPolicy(missing)).toThrow(/four|target|matrix/iu);

    const extra = clone(parsed);
    extra.jobs["package-target"].strategy.matrix.include.push({
      package_script: "linux:arm64",
      runner: "ubuntu-24.04-arm",
      runtime_target: "linux-arm64",
      rust_target: "aarch64-unknown-linux-gnu",
    });
    expect(() => assertReleaseHardeningWorkflowPolicy(extra)).toThrow(/four|target|matrix/iu);

    const unprotected = clone(parsed);
    delete unprotected.jobs["package-target"].environment;
    expect(() => assertReleaseHardeningWorkflowPolicy(unprotected)).toThrow(/environment|approval/iu);
  });

  it("rejects rebuilding after verification or publishing newly created bytes", async () => {
    const parsed = validWorkflow();
    const rebuild = clone(parsed);
    rebuild.jobs["aggregate-audit"].steps.push({ run: "pnpm build" });
    expect(() => assertReleaseHardeningWorkflowPolicy(rebuild)).toThrow(/rebuild|verified|aggregate/iu);

    const newBytes = clone(parsed);
    newBytes.jobs.publish.steps.push({ run: "echo mutation >> verified-release/new.dmg" });
    expect(() => assertReleaseHardeningWorkflowPolicy(newBytes)).toThrow(/publication|new bytes|mutation/iu);
  });

  it("publishes verified bytes through a non-overwriting draft release", () => {
    const missingDraft = validWorkflow();
    const missingDraftStep = namedStep(missingDraft, "publish", "Verify and publish");
    missingDraftStep.run = missingDraftStep.run
      .replace(/gh release create[^\n]*\n/u, "");
    expect(() => assertReleaseHardeningWorkflowPolicy(missingDraft)).toThrow(
      /draft|release|publication/iu,
    );

    const clobber = validWorkflow();
    const clobberStep = namedStep(clobber, "publish", "Verify and publish");
    clobberStep.run = clobberStep.run
      .replace("verified-release/*", "verified-release/* --clobber");
    expect(() => assertReleaseHardeningWorkflowPolicy(clobber)).toThrow(
      /clobber|overwrite|replace/iu,
    );

    const publishBeforeVerification = validWorkflow();
    namedStep(publishBeforeVerification, "publish", "Verify and publish").run = [
      "gh release create v${RELEASE_HARDENING_VERSION} --draft --verify-tag",
      "node scripts/quality/release-hardening/trusted-evidence.mjs verify-publication publication-request.json",
      "gh release upload v${RELEASE_HARDENING_VERSION} verified-release/*",
      "gh release edit v${RELEASE_HARDENING_VERSION} --draft=false",
    ].join("\n");
    expect(() => assertReleaseHardeningWorkflowPolicy(publishBeforeVerification)).toThrow(
      /before|order|verify|publication/iu,
    );
  });

  it("requires target and aggregate attestation steps", () => {
    expect(() => assertReleaseHardeningWorkflowPolicy(validWorkflow())).not.toThrow();

    const missingTarget = validWorkflow();
    missingTarget.jobs["package-target"].steps = missingTarget.jobs["package-target"].steps
      .filter((step: { uses?: string }) => !step.uses?.startsWith("actions/attest@"));
    expect(() => assertReleaseHardeningWorkflowPolicy(missingTarget)).toThrow(/attest/iu);

    const missingAggregate = validWorkflow();
    missingAggregate.jobs["aggregate-audit"].steps =
      missingAggregate.jobs["aggregate-audit"].steps
        .filter((step: { uses?: string }) => !step.uses?.startsWith("actions/attest@"));
    expect(() => assertReleaseHardeningWorkflowPolicy(missingAggregate)).toThrow(/attest/iu);

    const missingTargetChecksums = validWorkflow();
    missingTargetChecksums.jobs["package-target"].steps =
      missingTargetChecksums.jobs["package-target"].steps.filter(
        (step: { with?: Record<string, string> }) =>
          step.with?.["subject-checksums"] === undefined,
      );
    expect(() => assertReleaseHardeningWorkflowPolicy(missingTargetChecksums)).toThrow(
      /attest|checksum|subject/iu,
    );

    const selfReportedTargetPaths = validWorkflow();
    const targetAttestation = selfReportedTargetPaths.jobs["package-target"].steps
      .find((step: { with?: Record<string, string> }) =>
        step.with?.["subject-checksums"] !== undefined
      );
    targetAttestation.with = {
      "subject-path": "release/protected/**",
    };
    expect(() => assertReleaseHardeningWorkflowPolicy(selfReportedTargetPaths)).toThrow(
      /attest|checksum|subject/iu,
    );

    const missingAggregateChecksums = validWorkflow();
    missingAggregateChecksums.jobs["aggregate-audit"].steps =
      missingAggregateChecksums.jobs["aggregate-audit"].steps.filter(
        (step: { with?: Record<string, string> }) =>
          step.with?.["subject-checksums"] === undefined,
      );
    expect(() => assertReleaseHardeningWorkflowPolicy(missingAggregateChecksums)).toThrow(
      /aggregate|attest|checksum|subject/iu,
    );

    const targetAttestationBeforeChecksums = validWorkflow();
    const targetSteps = targetAttestationBeforeChecksums.jobs["package-target"].steps;
    const targetChecksumIndex = targetSteps.findIndex(
      (step: Record<string, any>) => step.name === "Write target checksums",
    );
    const targetAttestationIndex = targetSteps.findIndex(
      (step: Record<string, any>) =>
        step.with?.["subject-checksums"] ===
          "trusted/${{ matrix.runtime_target }}/subjects.sha256",
    );
    [targetSteps[targetChecksumIndex], targetSteps[targetAttestationIndex]] =
      [targetSteps[targetAttestationIndex], targetSteps[targetChecksumIndex]];
    expect(() => assertReleaseHardeningWorkflowPolicy(targetAttestationBeforeChecksums)).toThrow(
      /attest|before|checksum|order/iu,
    );

    const aggregateAttestationBeforeCreate = validWorkflow();
    const aggregateSteps = aggregateAttestationBeforeCreate.jobs["aggregate-audit"].steps;
    const aggregateCreateIndex = aggregateSteps.findIndex(
      (step: Record<string, any>) =>
        step.name === "Verify attestations and create aggregate",
    );
    const aggregateAttestationIndex = aggregateSteps.findIndex(
      (step: Record<string, any>) =>
        step.with?.["subject-checksums"] === "trusted/aggregate-subjects.sha256",
    );
    [aggregateSteps[aggregateCreateIndex], aggregateSteps[aggregateAttestationIndex]] =
      [aggregateSteps[aggregateAttestationIndex], aggregateSteps[aggregateCreateIndex]];
    expect(() => assertReleaseHardeningWorkflowPolicy(aggregateAttestationBeforeCreate)).toThrow(
      /aggregate|attest|before|order/iu,
    );
  });

  it("requires strict target collection, attestation verification, and aggregation", () => {
    const missingCollector = validWorkflow();
    missingCollector.jobs["package-target"].steps =
      missingCollector.jobs["package-target"].steps
        .filter((step: { run?: string }) => !step.run?.includes("collect-target"));
    expect(() => assertReleaseHardeningWorkflowPolicy(missingCollector)).toThrow(
      /target.*evidence|collect/iu,
    );

    const missingChecksumWriter = validWorkflow();
    missingChecksumWriter.jobs["package-target"].steps =
      missingChecksumWriter.jobs["package-target"].steps
        .filter((step: { run?: string }) => !step.run?.includes("write-checksums"));
    expect(() => assertReleaseHardeningWorkflowPolicy(missingChecksumWriter)).toThrow(
      /checksum|attest|subject/iu,
    );

    const missingVerification = validWorkflow();
    missingVerification.jobs["aggregate-audit"].steps =
      missingVerification.jobs["aggregate-audit"].steps.map(
        (step: { run?: string; uses?: string }) => step.run === undefined
          ? step
          : { ...step, run: step.run.replace(/gh attestation verify[^\n]*\n/u, "") },
      );
    expect(() => assertReleaseHardeningWorkflowPolicy(missingVerification)).toThrow(
      /attestation.*verif/iu,
    );

    const missingAggregation = validWorkflow();
    missingAggregation.jobs["aggregate-audit"].steps =
      missingAggregation.jobs["aggregate-audit"].steps.map(
        (step: { run?: string; uses?: string }) => step.run === undefined
          ? step
          : { ...step, run: step.run.replace(/node .*aggregate-audit\.mjs create[^\n]*/u, "") },
      );
    expect(() => assertReleaseHardeningWorkflowPolicy(missingAggregation)).toThrow(
      /aggregate/iu,
    );
  });

  it("requires native verification and all target reports before collection", () => {
    const missingVerifier = validWorkflow();
    const missingVerifierStep = namedStep(
      missingVerifier,
      "package-target",
      "Verify release target",
    );
    missingVerifierStep.run = missingVerifierStep.run.replace(
      /node --import \.\/scripts\/register-typescript-relative-loader\.mjs scripts\/release\/verify-target\.mjs[^\n]*/u,
      "",
    );
    expect(() => assertReleaseHardeningWorkflowPolicy(missingVerifier)).toThrow(
      /verify|signature|target/iu,
    );

    const missingStartup = validWorkflow();
    const missingStartupStep = namedStep(
      missingStartup,
      "package-target",
      "Verify target and collect lifecycle evidence",
    );
    missingStartupStep.run = missingStartupStep.run.replace(
      /node --import \.\/scripts\/register-typescript-relative-loader\.mjs scripts\/quality\/release-hardening\/startup\.mjs[^\n]*\n/u,
      "",
    );
    expect(() => assertReleaseHardeningWorkflowPolicy(missingStartup)).toThrow(
      /report|startup|evidence/iu,
    );

    const collectionBeforeVerification = validWorkflow();
    const steps = collectionBeforeVerification.jobs["package-target"].steps;
    const verificationIndex = steps.findIndex(
      (step: Record<string, any>) =>
        step.name === "Verify release target",
    );
    const collectionIndex = steps.findIndex(
      (step: Record<string, any>) => step.name === "Collect target evidence",
    );
    [steps[verificationIndex], steps[collectionIndex]] =
      [steps[collectionIndex], steps[verificationIndex]];
    expect(() => assertReleaseHardeningWorkflowPolicy(collectionBeforeVerification)).toThrow(
      /before|order|collect|verify/iu,
    );
  });

  it("requires the local gate and ordered release job dependencies", () => {
    const missingLocalGate = validWorkflow();
    missingLocalGate.jobs["local-audit"].steps =
      missingLocalGate.jobs["local-audit"].steps
        .filter((step: { run?: string }) => !step.run?.includes("release-hardening:gate"));
    expect(() => assertReleaseHardeningWorkflowPolicy(missingLocalGate)).toThrow(
      /local.*gate|audit/iu,
    );

    const packageWithoutLocal = validWorkflow();
    delete packageWithoutLocal.jobs["package-target"].needs;
    expect(() => assertReleaseHardeningWorkflowPolicy(packageWithoutLocal)).toThrow(
      /depend|local-audit|order/iu,
    );

    const aggregateWithoutTargets = validWorkflow();
    aggregateWithoutTargets.jobs["aggregate-audit"].needs = ["local-audit"];
    expect(() => assertReleaseHardeningWorkflowPolicy(aggregateWithoutTargets)).toThrow(
      /depend|package-target|order/iu,
    );

    const publishWithoutAggregate = validWorkflow();
    publishWithoutAggregate.jobs.publish.needs = ["package-target"];
    expect(() => assertReleaseHardeningWorkflowPolicy(publishWithoutAggregate)).toThrow(
      /depend|aggregate|order/iu,
    );
  });

  it("pins actions, maps each target to its runner, and limits job permissions", () => {
    const wrongRunner = validWorkflow();
    wrongRunner.jobs["package-target"].strategy.matrix.include[0].runner = "macos-14";
    expect(() => assertReleaseHardeningWorkflowPolicy(wrongRunner)).toThrow(
      /runner|matrix|target/iu,
    );

    const unpinnedAction = validWorkflow();
    unpinnedAction.jobs["local-audit"].steps.find(
      (step: Record<string, any>) => step.uses?.startsWith("actions/upload-artifact@"),
    ).uses = "actions/upload-artifact@v4";
    expect(() => assertReleaseHardeningWorkflowPolicy(unpinnedAction)).toThrow(/pin|action|sha/iu);

    const broadPackage = validWorkflow();
    broadPackage.jobs["package-target"].permissions.contents = "write";
    expect(() => assertReleaseHardeningWorkflowPolicy(broadPackage)).toThrow(/permission/iu);

    const missingIdentityToken = validWorkflow();
    delete missingIdentityToken.jobs["aggregate-audit"].permissions["id-token"];
    expect(() => assertReleaseHardeningWorkflowPolicy(missingIdentityToken)).toThrow(/permission/iu);

    const powerlessPublish = validWorkflow();
    powerlessPublish.jobs.publish.permissions.contents = "read";
    expect(() => assertReleaseHardeningWorkflowPolicy(powerlessPublish)).toThrow(/permission/iu);
  });

  it("fails dispatches from forks, non-main refs, mismatched identity, or absent approval", () => {
    const valid = {
      environment: "onepix-release-approval",
      inputs: {
        approve_paid_media_smoke: false,
        approve_signing_distribution: true,
        candidate_sha: "a".repeat(40),
        channel: "rc",
        version: "0.1.0-rc.1",
      },
      ref: "refs/heads/main",
      repository: "OnePix-ai/onePix",
      sha: "a".repeat(40),
      tag_sha: "a".repeat(40),
    } as const;
    expect(assertReleaseHardeningDispatchPolicy(valid)).toEqual({
      candidate_sha: "a".repeat(40),
      channel: "rc",
      version: "0.1.0-rc.1",
    });
    for (const patch of [
      { repository: "fork/onePix" },
      { ref: "refs/heads/feature" },
      { sha: "b".repeat(40) },
      { tag_sha: "b".repeat(40) },
      { environment: "unprotected" },
      { inputs: { ...valid.inputs, approve_signing_distribution: false } },
      { inputs: { ...valid.inputs, channel: "stable" } },
    ]) {
      expect(() => assertReleaseHardeningDispatchPolicy({ ...valid, ...patch })).toThrow();
    }
  });
});
