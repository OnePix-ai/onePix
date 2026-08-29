# Token Plan Agent Planning Compatibility Design

## Problem

onePix Agent planning always requests a JSON result. The Agent model bridge
therefore creates a `TextGenerationRequest` with `response_format: "json"`.
The Alibaba Cloud Model Studio Token Plan Chat Completions adapter translates
that into `response_format: { "type": "json_object" }`, but it leaves the
provider's thinking mode unspecified.

Alibaba Cloud documents the immediate request failure
`Json mode response is not supported when enable_thinking is true` and directs
clients to set `enable_thinking` to `false` when structured output requires
non-thinking mode. CC Switch independently identifies `enable_thinking` as the
Bailian/Qwen Chat Completions thinking switch. The existing onePix request is
therefore ambiguous for hybrid-thinking models and can be rejected before any
plan is generated.

The resulting `ProviderOperationError` is then collapsed to the single public
reason `provider_request_failed`. Authentication, permission, quota, rate
limit, network, timeout, configuration, and upstream rejection failures all
look identical, and retryability is incorrectly forced to `true`.

## Sources

- Alibaba Cloud Token Plan overview:
  <https://help.aliyun.com/zh/model-studio/token-plan-overview>
- Alibaba Cloud Token Plan quick start and OpenAI-compatible base URL:
  <https://help.aliyun.com/zh/model-studio/token-plan-personal-quick-start>
- Alibaba Cloud structured output requirements:
  <https://help.aliyun.com/zh/model-studio/qwen-structured-output>
- Alibaba Cloud error for JSON mode plus thinking:
  <https://help.aliyun.com/zh/model-studio/error-code>
- CC Switch Bailian/Qwen `enable_thinking` mapping at reviewed revision
  `3217f72596f2d1c0f879f0a05f83803825d9809f`:
  <https://github.com/farion1231/cc-switch/blob/3217f72596f2d1c0f879f0a05f83803825d9809f/src-tauri/src/proxy/providers/codex.rs#L576-L585>

## Requirements

1. Token Plan JSON Chat Completions requests must explicitly set
   `enable_thinking: false` alongside `response_format.type = "json_object"`.
2. Plain-text Token Plan requests must not gain an implicit thinking override.
3. The official Token Plan origin, Bearer authentication, Chat Completions
   path, and `max_completion_tokens` field remain unchanged.
4. Expected `ProviderOperationError` categories must survive the Agent runtime
   boundary as bounded public reasons with the provider's real retryability.
5. No upstream response body, exception message, credential, prompt, or other
   free text may cross the public Agent diagnostic boundary.
6. The renderer must present a localized, actionable explanation for each new
   public provider failure reason in both English and Simplified Chinese.
7. Legacy persisted `provider_request_failed` diagnostics remain valid and
   render with their existing fallback copy.

## Design

### Token Plan request construction

`buildTokenPlanChatRequest` owns the provider-specific wire contract. When the
portable request asks for JSON, it will add both fields atomically:

```json
{
  "enable_thinking": false,
  "response_format": { "type": "json_object" }
}
```

For `response_format: "text"`, neither field is emitted. This keeps direct text
generation behavior unchanged and confines the compatibility rule to the
provider adapter.

### Safe Agent failure classification

`providerPlanningFailure` will map `ProviderOperationError.failure.code` to a
bounded `AgentPlanningFailureReason`. The public contract gains these reasons:

- `provider_authentication_failed`
- `provider_configuration_invalid`
- `provider_network_unavailable`
- `provider_permission_denied`
- `provider_quota_exceeded`
- `provider_rate_limited`
- `provider_request_rejected`
- `provider_timeout`
- `provider_unavailable`

`OUTPUT_INVALID` remains `model_output_invalid_json`. Unknown exceptions and
provider codes without a more precise user action retain
`provider_request_failed`. Retryability comes from the original provider
failure rather than being overwritten.

The public object continues to contain only `schema_version`, `stage`, and the
enumerated `reason`; no free-form provider detail is persisted.

### Presentation

The existing conversation timeline and collapsible process disclosure will map
the new reasons to localized phrases and one of the existing bounded actions:

- credentials, permissions, and configuration: check settings;
- rate limit and transient availability: retry/check provider;
- quota: check the Token Plan subscription or quota;
- upstream rejection: verify the selected model and provider configuration;
- network and timeout: check connectivity/provider and retry.

## Verification

- A Token Plan adapter unit test must fail against the old JSON request and
  pass only when `enable_thinking: false` is present.
- Existing plain-text request assertions must prove the new field is absent.
- Agent runtime table tests must cover every mapped provider failure category,
  public reason, and retryability.
- Renderer tests must prove both the conversation reply and process disclosure
  render actionable copy without raw provider detail.
- Run the focused regression set during TDD, then run `pnpm verify:task` once
  after the final code change as required by `AGENTS.md`.

