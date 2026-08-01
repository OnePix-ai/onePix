from __future__ import annotations

import re
from collections.abc import Mapping
from urllib.parse import parse_qsl, urlsplit, urlunsplit

from .trace import TraceRecorder

REDACTED = "$REDACTED"
MEDIA = "$MEDIA"
SECRET_KEYS = frozenset(
    {
        "access-key",
        "api-key",
        "authorization",
        "iss",
        "password",
        "proxy-credentials",
        "proxy-password",
        "proxy-user",
        "proxy-username",
        "secret",
        "secret-key",
        "signature",
        "token",
    }
)
SIGNED_QUERY_KEYS = frozenset(
    {
        "access-key",
        "api-key",
        "awsaccesskeyid",
        "expires",
        "googleaccessid",
        "sig",
        "signature",
        "token",
        "x-goog-credential",
        "x-goog-signature",
    }
)
URL_PATTERN = re.compile(r"https?://[^\s<>'\"]+")


def _normalized_key(key: str) -> str:
    return key.strip().lower().replace("_", "-")


def _is_secret_key(key: str) -> bool:
    normalized = _normalized_key(key)
    return normalized in SECRET_KEYS or normalized.startswith("x-amz-")


def _is_signed_query_key(key: str) -> bool:
    normalized = _normalized_key(key)
    return _is_secret_key(key) or normalized in SIGNED_QUERY_KEYS


def redact_provider_value(value: object) -> object:
    if isinstance(value, Mapping):
        return {
            key: REDACTED if _is_secret_key(key) else redact_provider_value(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [redact_provider_value(item) for item in value]
    if isinstance(value, str):
        return URL_PATTERN.sub(lambda match: _redact_url(match.group(0)), value)
    return value


def redact_media_value(value: object) -> object:
    if isinstance(value, str) and value.startswith(("data:image/", "data:video/")):
        return MEDIA
    if isinstance(value, Mapping):
        return {
            key: REDACTED if _is_secret_key(key) else redact_media_value(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [redact_media_value(item) for item in value]
    return redact_provider_value(value)


def _redact_url(value: str) -> str:
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"}:
        return value

    netloc = parsed.netloc
    if parsed.username is not None or parsed.password is not None:
        host = parsed.hostname or ""
        if ":" in host and not host.startswith("["):
            host = f"[{host}]"
        try:
            port = f":{parsed.port}" if parsed.port is not None else ""
        except ValueError:
            port = ""
        netloc = f"{REDACTED}@{host}{port}"

    query = parsed.query
    query_keys = {key for key, _ in parse_qsl(query, keep_blank_values=True)}
    if any(_is_signed_query_key(key) for key in query_keys):
        query = REDACTED

    return urlunsplit((parsed.scheme, netloc, parsed.path, query, parsed.fragment))


def record_provider_trace(
    recorder: TraceRecorder,
    *,
    capability: str,
    provider: str,
    operation: str,
    request: object,
    polling: object,
    result: object = None,
    error: BaseException | None = None,
) -> None:
    safe_error = None
    if error is not None:
        message = redact_provider_value(str(error))
        try:
            safe_error = type(error)(message)
        except Exception:
            safe_error = RuntimeError(message)

    recorder.record(
        kind="provider",
        name=f"{provider}.{operation}",
        args=redact_media_value(
            {
                "capability": capability,
                "provider": provider,
                "operation": operation,
                "request": request,
                "polling": polling,
            }
        ),
        result=None if error is not None else redact_media_value(result),
        error=safe_error,
    )


def provider_trace_entries(recorder: TraceRecorder) -> list[dict[str, object]]:
    entries = []
    for record in recorder.records:
        if record.kind != "provider":
            continue
        if not isinstance(record.args, dict):
            raise TypeError("Provider trace args must normalize to a mapping")
        entry = dict(record.args)
        if record.error is None:
            entry["result"] = record.result
        else:
            entry["error"] = redact_provider_value(record.error)
        entries.append(entry)
    return entries


class ProviderTraceCapture:
    def __init__(
        self,
        recorder: TraceRecorder,
        *,
        capability: str,
        provider: str,
        operation: str,
    ) -> None:
        self.recorder = recorder
        self.capability = capability
        self.provider = provider
        self.operation = operation
        self.request: dict[str, object] = {}
        self.polling: list[object] = []

    def succeed(self, result: object) -> None:
        record_provider_trace(
            self.recorder,
            capability=self.capability,
            provider=self.provider,
            operation=self.operation,
            request=self.request,
            polling=self.polling,
            result=result,
        )

    def fail(self, error: BaseException) -> None:
        record_provider_trace(
            self.recorder,
            capability=self.capability,
            provider=self.provider,
            operation=self.operation,
            request=self.request,
            polling=self.polling,
            error=error,
        )
