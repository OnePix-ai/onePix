const repository = "OnePix-ai/onePix";
const repositoryURI = `https://github.com/${repository}`;
const oidcIssuer = "https://token.actions.githubusercontent.com";

function isRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value);
}

function workflowNameForRef(workflowRef) {
  if (
    typeof workflowRef === "string" &&
    workflowRef.startsWith(
      `${repository}/.github/workflows/desktop-build.yml@refs/`,
    )
  ) {
    return "Desktop package evidence";
  }
  if (
    typeof workflowRef === "string" &&
    workflowRef.startsWith(
      `${repository}/.github/workflows/media-resources-visual-windows.yml@refs/`,
    )
  ) {
    return "Windows template visual evidence";
  }
  return undefined;
}

function certificateMatches(certificate, provenance) {
  if (!isRecord(certificate) || !isRecord(provenance)) return false;
  const buildSignerURI = `https://github.com/${provenance.workflowRef}`;
  const runInvocationURI =
    `${repositoryURI}/actions/runs/${provenance.runId}/attempts/${provenance.runAttempt}`;
  const requiredClaims = {
    buildSignerDigest: provenance.workflowSha,
    buildSignerURI,
    buildTrigger: provenance.eventName,
    githubWorkflowRef: provenance.sourceRef,
    githubWorkflowName: workflowNameForRef(provenance.workflowRef),
    githubWorkflowRepository: repository,
    githubWorkflowSHA: provenance.sourceSha,
    githubWorkflowTrigger: provenance.eventName,
    issuer: oidcIssuer,
    runInvocationURI,
    runnerEnvironment: "github-hosted",
    sourceRepositoryDigest: provenance.sourceSha,
    sourceRepositoryRef: provenance.sourceRef,
    sourceRepositoryURI: repositoryURI,
    subjectAlternativeName: buildSignerURI,
  };
  return Object.entries(requiredClaims).every(
    ([claim, expected]) =>
      typeof expected === "string" &&
      certificate[claim] === expected,
  );
}

export function hasMatchingGitHubCertificate(results, provenance) {
  return Array.isArray(results) &&
    results.some((result) =>
      isRecord(result) &&
      isRecord(result.verificationResult) &&
      isRecord(result.verificationResult.signature) &&
      certificateMatches(
        result.verificationResult.signature.certificate,
        provenance,
      )
    );
}
