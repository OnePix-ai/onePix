import { loadCurrentWorktreeFiles } from "./self-contained-policy.mjs";

const HISTORICAL_PATH_PATTERNS = Object.freeze([
  /^docs\/superpowers\/plans\//u,
  /^docs\/superpowers\/specs\//u,
  /^docs\/migration\/(?:[^/]+-completion-audit|final-completion-audit)\.md$/u,
  /^docs\/migration\/migration-completion-cleanup-audit\.md$/u,
]);

const ACTIVE_MILESTONE_PATTERNS = Object.freeze([
  /(?:^|\/)m[0-9][a-e]?(?:[./_-]|$)/iu,
  /\btest:m[0-9][a-e]?(?:[:"'\s]|$)/iu,
  /\bvitest\.m[0-9][a-e]?(?:[._-]|$)/iu,
  /\bm[0-9][a-e]?_[a-z0-9_]+\b/iu,
  /\bmigration:(?:inventory|scan)\b/u,
  /\bscripts\/migration\//u,
  /\bdocs\/migration\/completion-inventory\.json\b/u,
  /(?:^|\/)migration-(?:characterization-coverage|completion-inventory|self-contained)(?:[._-]|$)/u,
]);

export function isHistoricalNamingPath(path) {
  return HISTORICAL_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

export function findActiveMilestoneReferences(entries) {
  return entries.flatMap(({ path, text }) => {
    if (isHistoricalNamingPath(path)) return [];
    const candidates = [path, text];
    const match = ACTIVE_MILESTONE_PATTERNS
      .map((pattern) => candidates.map((candidate) => candidate.match(pattern)?.[0]).find(Boolean))
      .find(Boolean);
    return match === undefined ? [] : [{ path, match }];
  });
}

export async function scanActiveCapabilityNames(repositoryRoot) {
  const files = await loadCurrentWorktreeFiles(repositoryRoot);
  return findActiveMilestoneReferences(
    files.map(({ path, bytes }) => ({
      path,
      text: bytes.includes(0) ? "" : bytes.toString("utf8"),
    })),
  );
}
