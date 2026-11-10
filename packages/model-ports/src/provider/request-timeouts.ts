/** Shared generation-request settings for every provider; transport settlement is separate. */
export const providerRequestTimeoutPolicy = Object.freeze({
  default_ms: 600_000,
  max_ms: 1_800_000,
  settlement_ms: 30_000,
});
