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

export function findActiveMilestoneReferences(entries) {
  return entries.flatMap(({ path, text }) => {
    if (isHistoricalNamingPath(path)) return [];
    const candidates = [path, text];
    for (const pattern of ACTIVE_MILESTONE_PATTERNS) {
      for (const candidate of candidates) {
        for (const result of candidate.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
          const match = result[0];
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
