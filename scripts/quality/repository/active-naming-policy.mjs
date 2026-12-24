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
  /\bm[0-9][a-e]?[A-Z][A-Za-z0-9_]*\b/u,
  /(?:^|[^A-Z0-9])M[0-9][A-E]?(?:[A-Z][A-Za-z0-9_]*|\b)/u,
  /\bmigration:(?:inventory|scan)\b/u,
  /\bscripts\/migration\//u,
  /\bdocs\/migration\/completion-inventory\.json\b/u,
  /(?:^|\/)migration-(?:characterization-coverage|completion-inventory|self-contained)(?:[._-]|$)/u,
]);

const APPROVED_OPAQUE_MILESTONE_MATCHES = Object.freeze(new Map([
  [
    "pnpm-lock.yaml",
    // Exact substrings from immutable package-integrity digests; none are semantic identifiers.
    Object.freeze(new Set([
      ["m", "6F1R3z8jjlf2imQHS2Qez5sjKWQzbuuhuJ"].join(""),
      ["m", "4EAhWJnUNSSw0ixs7"].join(""),
      ["m", "2HclBIujHzsxZ4VJVA"].join(""),
      ["bM", "6YXn7rxSgX97VjyiPl9W1i4Ka4fgKECEoFCKGpvBj5qArWIGgQjOwkgskQ"].join(""),
      ["pM", "0WBEtz"].join(""),
      ["rM", "1Pzy9GFMDLsXn1iHUm18nhKnNMWscjmp4"].join(""),
      ["tM", "1JzSyFAQ"].join(""),
      ["qM", "0Y7c3z1mrOTfFLids72RDQYVh9WpLEfR5WdpNX4fkig"].join(""),
      ["+M", "1VZ0PLM9sfsLVikjfx2hYBNALhrrOR2D3JjQA6AhlaSOgcR"].join(""),
      ["iM", "8IB8ipJz3UMJ9KXQd1RKQXpKp8Tutn80HZtWsu2u76w"].join(""),
      ["vM", "2YLOrA"].join(""),
      ["+M", "4Tpw"].join(""),
      ["oM", "1MxoRjEWkrCC3EtLi59TVawxTAn"].join(""),
      ["xM", "1To"].join(""),
      ["rM", "2DxA"].join(""),
      ["zM", "9XWjb33Wg7ziNT"].join(""),
      ["jM", "2YctQIvCT7GFzHwmfZPGo5wnrgkid0YQtnAleFSqumZm4az3n2BS"].join(""),
      ["vM", "2O8Q"].join(""),
      ["gM", "2OFba7hB"].join(""),
      ["aM", "7IhrLXu9BmnOGmmACak8fiUtOsYNWUS4uK7upbmHIBbLBeFeI"].join(""),
      ["eM", "0IBMJt8zfaxX1P3QhVwrYe"].join(""),
      ["wM", "7MoPojPxsOBYnyd2hy0bxtIlVrihNs9pj5SUvY8Zz1sQcQG2tG1hSr8PDxfgEB8RNKDhqbIlroIarSNDNsQ"].join(""),
      ["bM", "2O5Au6SO3AWCSEfW4mQ"].join(""),
      ["sM", "0S7B7XLXjKGzXxMDVFg7uEn706niAtyYovKbyq1oT9YwDcly721"].join(""),
      ["kM", "2Iry0G9hpr7"].join(""),
      ["bM", "8VfEQdmSMqcImWeeRbHwZjBjIFki"].join(""),
      ["yM", "4KPDFBwas08BgEob6Jw"].join(""),
      ["gM", "6FBxavitj7KaDq"].join(""),
      ["qM", "9BbEyacZcqIkP"].join(""),
      ["gM", "3WhchDElcfyo1x53pAeiSYzGgjzfiXiCtkuQ"].join(""),
      ["/M", "4YEgaLQTrkUw5H5r17Qni4bUVTlz8s"].join(""),
    ])),
  ],
  [
    "docs/user-guide/onePix-User-Guide-EN.md",
    // The audio file format listed in the supported import limits.
    Object.freeze(new Set([[" M", "4A"].join("")])),
  ],
  [
    "docs/user-guide/onePix-User-Guide-ZH.md",
    Object.freeze(new Set([["、M", "4A"].join("")])),
  ],
  [
    "packages/provider-adapters/test/http-transport.test.ts",
    // Exact substrings of the frozen transport and signature test fixtures.
    Object.freeze(new Set([["m", "2BKK"].join("")])),
  ],
  [
    "packages/provider-adapters/test/volcengine-signature.test.ts",
    Object.freeze(new Set([["zM", "2E0NDI5Mzk2MDZjNjFmMjc2MjRjMzg"].join("")])),
  ],
  [
    "tests/fixtures/compatibility/templates/projection-cases.json",
    // Exact substrings from the frozen gzip/Base64 compatibility payload.
    Object.freeze(new Set([
      ["m", "0eTP"].join(""),
      ["bM", "6Y1Ny67Oena7aj5f2qpbztq5x"].join(""),
    ])),
  ],
]));

export function isHistoricalNamingPath(path) {
  return HISTORICAL_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

export function isApprovedOpaqueMilestoneMatch(path, match) {
  return APPROVED_OPAQUE_MILESTONE_MATCHES.get(path)?.has(match) ?? false;
}

// Some matches in DSH and native loader digests are only four characters long.
// Scope these exceptions to their complete pinned lockfile resolutions.
const REVIEWED_LOCKFILE_RESOLUTIONS = new Set([
  "7kYdkHLChibeZaMIf97emtcgcM" + "5XbSeUpk2KMRsdCBJWB0NU074gSENezczWIRQ2cYBzaNnfEUwtJGXiVnjKqQ==",
  "XpwB8W0w/MHqNGL30BEoqzaGRA0wYiVl+F+pVcEH2EvIy2sAfe46kw66vRA/m" + "7JtYuYGtdrvXRUz91FbVJ08Xw==",
  "4LT7Hgx42F+5ZTJwf3wHASX/W/i75ZRwpKLi22Ebs8TFqM" + "7Z7xSv/mePAWIJAffbNqQ7qsOYpcCB8rEJWhKe3A==",
  "azSNOM5duU5c1ZiwHRr18a5i9dPMUaRbTiYnQB/kUn19uz6JjyLoKHG2gIcbzoHcE+X7gM" + "9W+/V4bzH4jYzTMA==",
].map(digest => `    resolution: {integrity: sha512-${digest}}`));

function isReviewedContext(path, text, result) {
  if (path === "pnpm-lock.yaml") {
    const start = text.lastIndexOf("\n", result.index) + 1;
    const end = text.indexOf("\n", result.index);
    return REVIEWED_LOCKFILE_RESOLUTIONS.has(text.slice(start, end < 0 ? undefined : end).replace(/\r$/u, ""));
  }
  const before = text.slice(0, result.index);
  const after = text.slice(result.index + result[0].length);
  if (result[0] === ["-M", "4"].join("")) {
    return /(?:^|["`/])MiniMax$/u.test(before) && /^["`)]/u.test(after);
  }
  if (path !== "skills/onepix-cli-dev/references/requests.md") return false;
  return (result[0] === [" M", "4A"].join("") &&
    before.endsWith("Qwen3-ASR excludes") && after.startsWith(".")) ||
    (result[0] === ["/M", "4A"].join("") &&
      before.endsWith("WAV/MP3") && after.startsWith(" files"));
}

export function findActiveMilestoneReferences(entries) {
  return entries.flatMap(({ path, text }) => {
    if (isHistoricalNamingPath(path)) return [];
    const candidates = [path, text];
    for (const pattern of ACTIVE_MILESTONE_PATTERNS) {
      for (const candidate of candidates) {
        for (const result of candidate.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
          const match = result[0];
          if (candidate !== path && isReviewedContext(path, candidate, result)) continue;
          if (!isApprovedOpaqueMilestoneMatch(path, match)) return [{ path, match }];
        }
      }
    }
    return [];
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
