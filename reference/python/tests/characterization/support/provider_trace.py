from __future__ import annotations

from urllib.parse import parse_qsl, urlsplit, urlunsplit

SECRET_KEYS = frozenset(
    {
        "api-key",
        "api_key",
        "authorization",
        "password",
        "proxy_password",
        "secret",
        "secret_key",
        "token",
    }
)
SIGNED_QUERY_KEYS = frozenset(
    {
        "expires",
        "signature",
        "token",
        "x-amz-credential",
        "x-amz-signature",
    }
)


def redact_provider_value(value: object) -> object:
    if isinstance(value, dict):
        return {
            key: "$REDACTED"
            if key.lower() in SECRET_KEYS
            else redact_provider_value(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact_provider_value(item) for item in value]
    if isinstance(value, tuple):
        return [redact_provider_value(item) for item in value]
    if isinstance(value, str):
        return _redact_signed_url(value)
    return value


def _redact_signed_url(value: str) -> str:
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.query:
        return value
    query_keys = {key.lower() for key, _ in parse_qsl(parsed.query, keep_blank_values=True)}
    if not query_keys.intersection(SIGNED_QUERY_KEYS):
        return value
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "$REDACTED", parsed.fragment))
