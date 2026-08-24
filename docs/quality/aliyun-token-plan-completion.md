# Alibaba Cloud Model Studio Token Plan Personal completion record

Status: offline integration complete; all reviewed categories are runtime-enabled.

The Personal-plan profile targets only the China (Beijing) Token Plan authority.
After a credential is configured, onePix authenticates with
`GET /compatible-mode/v1/models`, derives the available model descriptors, and
merges the six reviewed native-only models that the OpenAI-compatible listing
does not expose. New model IDs returned by the service are admitted with
conservative capability inference instead of requiring a product release.
onePix exposes the resulting profile through both Direct and Agent leases
without product-side Token Plan capability restrictions.

| Category | Reviewed implementation evidence |
| --- | --- |
| Text and reasoning | `token-plan-text.test.ts`, exact Chat Completions authority and sanitized usage |
| Vision | `token-plan-vision.test.ts`, task-owned image/video Data URLs |
| Image | `token-plan-image.test.ts`, exact multimodal-generation route |
| Video | `token-plan-video.test.ts`, HappyHorse submit/poll/cancel/recovery |
| TTS | `token-plan-tts.test.ts`, exact SpeechSynthesizer route and binary finalization |
| ASR | `token-plan-asr.test.ts` and `transcription-pipeline.test.ts` |
| Harness | `token-plan-responses-codec.test.ts`, `token-plan-managed-text.test.ts`, explicit renderer consent |
| Realtime speech | `token-plan-realtime.test.ts`, `token-plan-realtime-socket.test.ts`; production WebSocket transport with single-use credential injection |
| Desktop profile | `provider-settings.test.tsx`, credential-driven refresh and separate Agent planning default |
| Model discovery | `token-plan-catalog.test.ts`, authenticated OpenAI-compatible listing plus reviewed native-only descriptors |
| aliQwen regression | `provider-settings-service.test.ts`, canonical `/compatible-mode/v1` accepted |

`token-plan:gate` is offline and deterministic. The separate
`token-plan:realtime:verify` command requires an operator-provided Personal-plan
key and writes only the fixed host/model, accepted event names, timestamp,
result, and an optional sanitized transcript digest. It never writes a key or
raw WebSocket frame. This optional operator check supplements the enabled
runtime transport; it is not a product-side capability gate.
