export type DownloadPolicyDenialReason =
  | "address"
  | "credentials"
  | "protocol"
  | "url";

const authenticCanonicalTargets = new WeakSet<object>();
const authenticReviewedTargets = new WeakSet<object>();

export interface CanonicalDownloadTarget {
  readonly hostHeader: string;
  readonly hostname: string;
  readonly normalizedUrl: string;
  readonly origin: string;
  readonly port: number;
  readonly protocol: "http:" | "https:";
  readonly requestTarget: string;
  readonly serverName?: string;
}

export interface ReviewedDownloadTarget extends CanonicalDownloadTarget {
  readonly addresses: readonly string[];
}

export type DownloadTargetClassification =
  | {
      readonly allowed: false;
      readonly reason: DownloadPolicyDenialReason;
    }
  | {
      readonly allowed: true;
      readonly target: ReviewedDownloadTarget;
    };

declare const localServiceCapabilityBrand: unique symbol;

export interface LocalServiceCapability {
  readonly [localServiceCapabilityBrand]: true;
  readonly host: string;
  readonly port: number;
  readonly protocol: "http:" | "https:";
  allows(source: string): boolean;
}

interface ParsedAddress {
  readonly canonical: string;
  readonly public: boolean;
}

export function classifyDownloadTarget(
  source: string,
  addresses: readonly string[],
): DownloadTargetClassification {
  const canonical = canonicalizeDownloadTarget(source);
  if ("reason" in canonical) {
    return denied(canonical.reason);
  }
  return classifyCanonicalTarget(canonical.target, addresses);
}

function canonicalizeDownloadTarget(
  source: string,
):
  | { readonly target: CanonicalDownloadTarget }
  | { readonly reason: Exclude<DownloadPolicyDenialReason, "address"> } {
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return { reason: "url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { reason: "protocol" };
  }
  if (url.username !== "" || url.password !== "") {
    return { reason: "credentials" };
  }

  const hostname = unbracket(url.hostname).toLowerCase();
  if (hostname.length === 0 || hostname.endsWith(".")) {
    return { reason: "url" };
  }
  const protocol = url.protocol;
  const port =
    url.port === "" ? (protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return { reason: "url" };
  }
  url.hash = "";
  const hostAddress = parseAddress(hostname);
  const target = Object.freeze({
    hostHeader: url.host,
    hostname,
    normalizedUrl: url.toString(),
    origin: url.origin,
    port,
    protocol,
    requestTarget: `${url.pathname}${url.search}`,
    ...(hostAddress === undefined ? { serverName: hostname } : {}),
  });
  authenticCanonicalTargets.add(target);
  return { target };
}

function classifyCanonicalTarget(
  canonical: CanonicalDownloadTarget,
  addresses: readonly string[],
): DownloadTargetClassification {
  if (
    !isAuthenticCanonicalTarget(canonical) ||
    !Array.isArray(addresses) ||
    addresses.length > 16
  ) {
    return denied("address");
  }
  const parsedAddresses = addresses.map(parseAddress);
  if (
    parsedAddresses.length === 0 ||
    parsedAddresses.some((address) => address === undefined || !address.public)
  ) {
    return denied("address");
  }

  const hostAddress = parseAddress(canonical.hostname);
  const canonicalAddresses = [
    ...new Set(
      parsedAddresses.map((address) => (address as ParsedAddress).canonical),
    ),
  ].sort(compareText);
  if (
    hostAddress !== undefined &&
    (canonicalAddresses.length !== 1 ||
      canonicalAddresses[0] !== hostAddress.canonical)
  ) {
    return denied("address");
  }

  const target = Object.freeze({
    ...canonical,
    addresses: Object.freeze(canonicalAddresses),
  });
  authenticReviewedTargets.add(target);
  return {
    allowed: true,
    target,
  };
}

export class GenericDownloadPolicy {
  canonicalize(source: string): CanonicalDownloadTarget {
    const result = canonicalizeDownloadTarget(source);
    if ("reason" in result) {
      throw policyDenied();
    }
    return result.target;
  }

  canonicalizeRedirect(
    initial: ReviewedDownloadTarget,
    current: ReviewedDownloadTarget,
    location: string,
  ): CanonicalDownloadTarget {
    if (
      !isAuthenticReviewedTarget(initial) ||
      !isAuthenticReviewedTarget(current)
    ) {
      throw policyDenied();
    }
    let source: string;
    try {
      source = new URL(location, current.normalizedUrl).toString();
    } catch {
      throw policyDenied();
    }
    const target = this.canonicalize(source);
    if (target.origin !== initial.origin) {
      throw policyDenied();
    }
    return target;
  }

  review(
    source: string,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    const classification = classifyDownloadTarget(source, addresses);
    if (!classification.allowed) {
      throw policyDenied();
    }
    return classification.target;
  }

  reviewCanonical(
    canonical: CanonicalDownloadTarget,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    const classification = classifyCanonicalTarget(canonical, addresses);
    if (!classification.allowed) {
      throw policyDenied();
    }
    return classification.target;
  }

  reviewRedirect(
    initial: ReviewedDownloadTarget,
    source: string,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    if (!isAuthenticReviewedTarget(initial)) {
      throw policyDenied();
    }
    const target = this.review(source, addresses);
    if (
      target.origin !== initial.origin ||
      !sameStrings(target.addresses, initial.addresses)
    ) {
      throw policyDenied();
    }
    return target;
  }

  acceptsConnectedAddress(
    target: ReviewedDownloadTarget,
    address: string,
  ): boolean {
    if (!isAuthenticReviewedTarget(target)) {
      return false;
    }
    const parsed = parseAddress(address);
    return (
      parsed !== undefined &&
      parsed.public &&
      target.addresses.includes(parsed.canonical)
    );
  }
}

export type DirectMediaOutputPolicyId =
  | "none"
  | "base64-only"
  | "same-origin"
  | "dashscope-managed"
  | "ark-managed"
  | "kling-managed"
  | "wavespeed-managed";

export interface DirectMediaOutputPolicyInput {
  readonly endpoint_origin: string;
  readonly policy_id: DirectMediaOutputPolicyId;
  readonly result_origins: readonly string[];
}

export interface DirectMediaOutputHostRule {
  readonly host_pattern: string;
  readonly port: 443;
}

export interface DirectMediaOutputPolicyRule {
  readonly allow_configured_origins: boolean;
  readonly allow_endpoint_origin: boolean;
  readonly host_rules: readonly DirectMediaOutputHostRule[];
  readonly version: 1;
}

type DirectMediaOutputPolicyRuleManifest = Readonly<
  Record<DirectMediaOutputPolicyId, DirectMediaOutputPolicyRule>
>;

const directMediaOutputPolicyRuleManifestValue: DirectMediaOutputPolicyRuleManifest = {
  "none": {
    allow_configured_origins: false,
    allow_endpoint_origin: false,
    host_rules: [],
    version: 1,
  },
  "base64-only": {
    allow_configured_origins: false,
    allow_endpoint_origin: false,
    host_rules: [],
    version: 1,
  },
  "same-origin": {
    allow_configured_origins: true,
    allow_endpoint_origin: true,
    host_rules: [],
    version: 1,
  },
  "dashscope-managed": {
    allow_configured_origins: true,
    allow_endpoint_origin: true,
    host_rules: [
      {
        host_pattern: "^result-[a-z0-9]{1,32}\\.oss-cn-beijing\\.aliyuncs\\.com$",
        port: 443,
      },
      {
        host_pattern: "^dashscope-result-bj\\.oss-cn-beijing\\.aliyuncs\\.com$",
        port: 443,
      },
      // Exact result buckets in Model Studio video and Qwen Cloud task-response examples.
      { host_pattern: "^dashscope-result-sg\\.oss-ap-southeast-1\\.aliyuncs\\.com$", port: 443 },
      { host_pattern: "^dashscope-result-sh\\.oss-cn-shanghai\\.aliyuncs\\.com$", port: 443 },
      { host_pattern: "^dashscope-result-(?:bj|sh)\\.oss-accelerate\\.aliyuncs\\.com$", port: 443 },
      { host_pattern: "^dashscope-result-wlcb\\.oss-cn-wulanchabu\\.aliyuncs\\.com$", port: 443 },
      {
        host_pattern: "^dashscope-result-sz\\.oss-cn-shenzhen\\.aliyuncs\\.com$",
        port: 443,
      },
      {
        host_pattern: "^dashscope-[a-z0-9]{4}\\.oss-accelerate\\.aliyuncs\\.com$",
        port: 443,
      },
    ],
    version: 1,
  },
  "ark-managed": {
    allow_configured_origins: true,
    allow_endpoint_origin: true,
    host_rules: [
      {
        host_pattern: "^result-[a-z0-9]{1,32}\\.tos-cn-beijing\\.volces\\.com$",
        port: 443,
      },
      {
        host_pattern: "^ark-(?:acg|content-generation)-cn-beijing\\.tos-cn-beijing\\.volces\\.com$",
        port: 443,
      },
    ],
    version: 1,
  },
  "kling-managed": {
    allow_configured_origins: true,
    allow_endpoint_origin: true,
    host_rules: [
      {
        host_pattern: "^cdn-[a-z0-9]{1,32}\\.klingai\\.com$",
        port: 443,
      },
    ],
    version: 1,
  },
  "wavespeed-managed": {
    allow_configured_origins: true,
    allow_endpoint_origin: false,
    host_rules: [
      {
        host_pattern: "^static\\.wavespeed\\.ai$",
        port: 443,
      },
    ],
    version: 1,
  },
};

export const directMediaOutputPolicyRuleManifest = deepFreeze(
  directMediaOutputPolicyRuleManifestValue,
) as DirectMediaOutputPolicyRuleManifest;

const authenticDirectMediaOutputPolicies = new WeakSet<object>();
const directMediaOutputPolicyStates = new WeakMap<object, DirectMediaOutputPolicyState>();

interface DirectMediaOutputPolicyState {
  readonly allowed_origins: readonly string[];
  readonly endpoint_origin: string;
  readonly policy_id: DirectMediaOutputPolicyId;
  readonly result_origins: readonly string[];
  readonly rule: DirectMediaOutputPolicyRule;
}

export class DirectMediaOutputDownloadPolicy {
  readonly endpoint_origin: string;
  readonly policy_id: DirectMediaOutputPolicyId;
  readonly result_origins: readonly string[];
  readonly version: 1;

  constructor(input: DirectMediaOutputPolicyInput) {
    const snapshot = snapshotDirectMediaOutputPolicyInput(input);
    const rule = directMediaOutputPolicyRuleManifest[snapshot.policy_id];
    if (!rule.allow_configured_origins && snapshot.result_origins.length > 0) {
      throw directMediaPolicyInvalid();
    }

    const allowedOrigins = [...new Set([
      ...(rule.allow_endpoint_origin ? [snapshot.endpoint_origin] : []),
      ...snapshot.result_origins,
    ])];
    const state: DirectMediaOutputPolicyState = Object.freeze({
      allowed_origins: Object.freeze(allowedOrigins),
      endpoint_origin: snapshot.endpoint_origin,
      policy_id: snapshot.policy_id,
      result_origins: Object.freeze([...snapshot.result_origins]),
      rule,
    });
    this.endpoint_origin = state.endpoint_origin;
    this.policy_id = state.policy_id;
    this.result_origins = state.result_origins;
    this.version = rule.version;
    directMediaOutputPolicyStates.set(this, state);
    authenticDirectMediaOutputPolicies.add(this);
    Object.freeze(this);
  }

  canonicalize(source: string): CanonicalDownloadTarget {
    const state = directMediaOutputPolicyState(this);
    const target = new GenericDownloadPolicy().canonicalize(source);
    assertDirectMediaTargetAllowed(target, state);
    return target;
  }

  canonicalizeRedirect(
    initial: ReviewedDownloadTarget,
    current: ReviewedDownloadTarget,
    location: string,
  ): CanonicalDownloadTarget {
    const state = directMediaOutputPolicyState(this);
    return canonicalizeDirectMediaRedirect(state, initial, current, location);
  }

  review(source: string, addresses: readonly string[]): ReviewedDownloadTarget {
    const state = directMediaOutputPolicyState(this);
    const target = new GenericDownloadPolicy().review(source, addresses);
    assertDirectMediaTargetAllowed(target, state);
    return target;
  }

  reviewCanonical(
    canonical: CanonicalDownloadTarget,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    const state = directMediaOutputPolicyState(this);
    assertDirectMediaTargetAllowed(canonical, state);
    return new GenericDownloadPolicy().reviewCanonical(canonical, addresses);
  }

  reviewRedirect(
    initial: ReviewedDownloadTarget,
    source: string,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    const state = directMediaOutputPolicyState(this);
    return reviewDirectMediaRedirect(state, initial, source, addresses);
  }

  acceptsConnectedAddress(target: ReviewedDownloadTarget, address: string): boolean {
    if (!isAuthenticDirectMediaOutputPolicy(this)) return false;
    const state = directMediaOutputPolicyState(this);
    if (!isAuthenticReviewedTarget(target)) return false;
    try {
      assertDirectMediaTargetAllowed(target, state);
    } catch {
      return false;
    }
    return new GenericDownloadPolicy().acceptsConnectedAddress(target, address);
  }
}

export async function computeDirectMediaOutputPolicyDigest(
  input: DirectMediaOutputPolicyInput,
): Promise<string> {
  const policy = new DirectMediaOutputDownloadPolicy(input);
  const state = directMediaOutputPolicyState(policy);
  const descriptor = JSON.stringify({
    code_rules: state.rule,
    endpoint_origin: state.endpoint_origin,
    policy_id: state.policy_id,
    result_origins: [...state.result_origins].sort(compareText),
    version: state.rule.version,
  });
  const bytes = new TextEncoder().encode(
    `onepix-direct-media-output-policy-v${state.rule.version}\0${descriptor}`,
  );
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function snapshotDirectMediaOutputPolicyInput(
  value: unknown,
): DirectMediaOutputPolicyInput {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    throw directMediaPolicyInvalid();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.getOwnPropertyNames(descriptors).sort(compareText);
  if (keys.join("\0") !== "endpoint_origin\0policy_id\0result_origins") {
    throw directMediaPolicyInvalid();
  }
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor)) {
      throw directMediaPolicyInvalid();
    }
  }

  const endpointOrigin = normalizeExactHttpsOrigin(descriptors.endpoint_origin!.value);
  const policyId = descriptors.policy_id!.value;
  if (
    typeof policyId !== "string" ||
    !Object.hasOwn(directMediaOutputPolicyRuleManifest, policyId)
  ) {
    throw directMediaPolicyInvalid();
  }
  const resultOrigins = snapshotExactOriginList(descriptors.result_origins!.value);
  for (let index = 1; index < resultOrigins.length; index += 1) {
    if (compareText(resultOrigins[index - 1]!, resultOrigins[index]!) >= 0) {
      throw directMediaPolicyInvalid();
    }
  }
  return {
    endpoint_origin: endpointOrigin,
    policy_id: policyId as DirectMediaOutputPolicyId,
    result_origins: resultOrigins,
  };
}

function snapshotExactOriginList(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Object.getOwnPropertySymbols(value).length > 0
  ) {
    throw directMediaPolicyInvalid();
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (lengthDescriptor === undefined || !("value" in lengthDescriptor)) {
    throw directMediaPolicyInvalid();
  }
  const lengthValue = lengthDescriptor.value;
  if (typeof lengthValue !== "number" || !Number.isInteger(lengthValue) || lengthValue < 0) {
    throw directMediaPolicyInvalid();
  }
  const length = lengthValue;
  for (const key of Object.getOwnPropertyNames(descriptors)) {
    if (key === "length") continue;
    const index = Number(key);
    const descriptor = descriptors[key];
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= length ||
      String(index) !== key ||
      descriptor === undefined ||
      !("value" in descriptor) ||
      !descriptor.enumerable
    ) {
      throw directMediaPolicyInvalid();
    }
  }
  const origins: string[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (descriptor === undefined || !("value" in descriptor)) {
      throw directMediaPolicyInvalid();
    }
    origins.push(normalizeExactHttpsOrigin(descriptor.value));
  }
  return origins;
}

function normalizeExactHttpsOrigin(value: unknown): string {
  if (typeof value !== "string") throw directMediaPolicyInvalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw directMediaPolicyInvalid();
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    value !== url.origin ||
    parseAddress(unbracket(url.hostname)) !== undefined ||
    !isDnsOriginHostname(url.hostname)
  ) {
    throw directMediaPolicyInvalid();
  }
  return url.origin;
}

function isDnsOriginHostname(hostname: string): boolean {
  const labels = hostname.split(".");
  return (
    labels.length >= 2 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)) &&
    /^[a-z]{2,63}$/u.test(labels.at(-1) ?? "")
  );
}

function directMediaOutputPolicyState(
  value: unknown,
): DirectMediaOutputPolicyState {
  if (!isAuthenticDirectMediaOutputPolicy(value)) {
    throw policyDenied();
  }
  const state = directMediaOutputPolicyStates.get(value);
  if (state === undefined) throw policyDenied();
  return state;
}

function isAuthenticDirectMediaOutputPolicy(value: unknown): value is object {
  return typeof value === "object" && value !== null && authenticDirectMediaOutputPolicies.has(value);
}

function assertDirectMediaTargetAllowed(
  target: CanonicalDownloadTarget,
  state: DirectMediaOutputPolicyState,
): void {
  if (
    target.protocol !== "https:" ||
    (!state.allowed_origins.includes(target.origin) && !hostMatchesRule(target, state.rule))
  ) {
    throw policyDenied();
  }
}

function canonicalizeDirectMediaRedirect(
  state: DirectMediaOutputPolicyState,
  initial: ReviewedDownloadTarget,
  current: ReviewedDownloadTarget,
  location: string,
): CanonicalDownloadTarget {
  if (
    !isAuthenticReviewedTarget(initial) ||
    !isAuthenticReviewedTarget(current)
  ) {
    throw policyDenied();
  }
  assertDirectMediaTargetAllowed(initial, state);
  assertDirectMediaTargetAllowed(current, state);

  let source: string;
  try {
    source = new URL(location, current.normalizedUrl).toString();
  } catch {
    throw policyDenied();
  }
  const target = new GenericDownloadPolicy().canonicalize(source);
  assertDirectMediaTargetAllowed(target, state);
  return target;
}

function reviewDirectMediaRedirect(
  state: DirectMediaOutputPolicyState,
  initial: ReviewedDownloadTarget,
  source: string,
  addresses: readonly string[],
): ReviewedDownloadTarget {
  if (!isAuthenticReviewedTarget(initial)) {
    throw policyDenied();
  }
  assertDirectMediaTargetAllowed(initial, state);

  const target = new GenericDownloadPolicy().review(source, addresses);
  assertDirectMediaTargetAllowed(target, state);
  if (
    target.origin === initial.origin &&
    !sameStrings(target.addresses, initial.addresses)
  ) {
    throw policyDenied();
  }
  return target;
}

function hostMatchesRule(
  target: CanonicalDownloadTarget,
  rule: DirectMediaOutputPolicyRule,
): boolean {
  return rule.host_rules.some(
    (hostRule) =>
      target.port === hostRule.port && new RegExp(hostRule.host_pattern, "u").test(target.hostname),
  );
}

function directMediaPolicyInvalid(): TypeError {
  return new TypeError("Direct media output policy is invalid");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

// Versioned against official RunningHub workflow result examples.
export const runningHubReviewedOutputOrigins = Object.freeze([
  "https://rh-images.xiaoyaoyou.com",
] as const);

export class RunningHubOutputDownloadPolicy {
  readonly #generic = new GenericDownloadPolicy();

  acceptsConnectedAddress(
    target: ReviewedDownloadTarget,
    address: string,
  ): boolean {
    return this.#generic.acceptsConnectedAddress(target, address);
  }

  canonicalize(source: string): CanonicalDownloadTarget {
    const target = this.#generic.canonicalize(source);
    this.#assertReviewedOrigin(target);
    return target;
  }

  canonicalizeRedirect(
    initial: ReviewedDownloadTarget,
    current: ReviewedDownloadTarget,
    location: string,
  ): CanonicalDownloadTarget {
    const target = this.#generic.canonicalizeRedirect(initial, current, location);
    this.#assertReviewedOrigin(target);
    return target;
  }

  review(
    source: string,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    const target = this.#generic.review(source, addresses);
    this.#assertReviewedOrigin(target);
    return target;
  }

  reviewCanonical(
    canonical: CanonicalDownloadTarget,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    this.#assertReviewedOrigin(canonical);
    return this.#generic.reviewCanonical(canonical, addresses);
  }

  reviewRedirect(
    initial: ReviewedDownloadTarget,
    source: string,
    addresses: readonly string[],
  ): ReviewedDownloadTarget {
    const target = this.#generic.reviewRedirect(initial, source, addresses);
    this.#assertReviewedOrigin(target);
    return target;
  }

  #assertReviewedOrigin(target: CanonicalDownloadTarget): void {
    if (
      target.protocol !== "https:" ||
      !runningHubReviewedOutputOrigins.includes(
        target.origin as (typeof runningHubReviewedOutputOrigins)[number],
      )
    ) {
      throw policyDenied();
    }
  }
}

function denied(reason: DownloadPolicyDenialReason): DownloadTargetClassification {
  return Object.freeze({ allowed: false, reason });
}

function policyDenied(): TypeError {
  return new TypeError("Download target denied");
}

function isAuthenticCanonicalTarget(
  value: unknown,
): value is CanonicalDownloadTarget {
  return (
    typeof value === "object" &&
    value !== null &&
    authenticCanonicalTargets.has(value)
  );
}

function isAuthenticReviewedTarget(
  value: unknown,
): value is ReviewedDownloadTarget {
  return (
    typeof value === "object" &&
    value !== null &&
    authenticReviewedTargets.has(value)
  );
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function parseAddress(value: unknown): ParsedAddress | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const input = unbracket(value).toLowerCase();
  const ipv4 = parseIpv4(input);
  if (ipv4 !== undefined) {
    return Object.freeze({
      canonical: ipv4.join("."),
      public: isPublicIpv4(ipv4),
    });
  }
  const ipv6 = parseIpv6(input);
  if (ipv6 === undefined) {
    return undefined;
  }
  const mapped = mappedIpv4(ipv6);
  return Object.freeze({
    canonical: ipv6.map((part) => part.toString(16)).join(":"),
    public: mapped === undefined ? isPublicIpv6(ipv6) : isPublicIpv4(mapped),
  });
}

function parseIpv4(value: string): readonly number[] | undefined {
  const parts = value.split(".");
  if (
    parts.length !== 4 ||
    parts.some((part) => !/^(?:0|[1-9][0-9]{0,2})$/u.test(part))
  ) {
    return undefined;
  }
  const octets = parts.map(Number);
  return octets.every((octet) => octet <= 255) ? octets : undefined;
}

function parseIpv6(value: string): readonly number[] | undefined {
  if (value.includes("%") || value.split("::").length > 2) {
    return undefined;
  }
  if (
    value.includes(".") &&
    !value.slice(value.lastIndexOf(":") + 1).includes(".")
  ) {
    return undefined;
  }
  const compressed = value.includes("::");
  const [leftText, rightText = ""] = value.split("::");
  const left = parseIpv6Parts(leftText ?? "");
  const right = parseIpv6Parts(rightText);
  if (left === undefined || right === undefined) {
    return undefined;
  }
  const explicit = left.length + right.length;
  if ((!compressed && explicit !== 8) || (compressed && explicit >= 8)) {
    return undefined;
  }
  return [
    ...left,
    ...Array.from({ length: 8 - explicit }, () => 0),
    ...right,
  ];
}

function parseIpv6Parts(value: string): readonly number[] | undefined {
  if (value === "") {
    return [];
  }
  const tokens = value.split(":");
  const parts: number[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.includes(".")) {
      if (index !== tokens.length - 1) {
        return undefined;
      }
      const ipv4 = parseIpv4(token);
      if (ipv4 === undefined) {
        return undefined;
      }
      parts.push(ipv4[0]! * 256 + ipv4[1]!, ipv4[2]! * 256 + ipv4[3]!);
      continue;
    }
    if (!/^[a-f0-9]{1,4}$/u.test(token)) {
      return undefined;
    }
    parts.push(Number.parseInt(token, 16));
  }
  return parts;
}

function mappedIpv4(parts: readonly number[]): readonly number[] | undefined {
  if (
    parts.slice(0, 5).some((part) => part !== 0) ||
    parts[5] !== 0xffff
  ) {
    return undefined;
  }
  return [
    parts[6]! >> 8,
    parts[6]! & 0xff,
    parts[7]! >> 8,
    parts[7]! & 0xff,
  ];
}

function isPublicIpv4(parts: readonly number[]): boolean {
  const [a, b, c] = parts as [number, number, number, number];
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isPublicIpv6(parts: readonly number[]): boolean {
  const first = parts[0]!;
  if (first < 0x2000 || first > 0x3fff) {
    return false;
  }
  if (first === 0x2001 && parts[1]! <= 0x01ff) {
    return isGloballyReachableIetfAssignment(parts);
  }
  return !(
    (first === 0x2001 && parts[1] === 0x0db8) ||
    first === 0x2002 ||
    (first === 0x3fff && (parts[1]! & 0xf000) === 0)
  );
}

function isGloballyReachableIetfAssignment(
  parts: readonly number[],
): boolean {
  const second = parts[1]!;
  if (
    second === 0x0001 &&
    parts.slice(2, 7).every((part) => part === 0) &&
    (parts[7] === 1 || parts[7] === 2 || parts[7] === 3)
  ) {
    return true;
  }
  return (
    second === 0x0003 ||
    (second === 0x0004 && parts[2] === 0x0112) ||
    (second & 0xfff0) === 0x0020 ||
    (second & 0xfff0) === 0x0030
  );
}

function unbracket(value: string): string {
  return value.startsWith("[") && value.endsWith("]")
    ? value.slice(1, -1)
    : value;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
