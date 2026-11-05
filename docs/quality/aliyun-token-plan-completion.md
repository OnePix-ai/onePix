# Alibaba Cloud Model Studio Token Plan Personal completion record

Status: offline integration complete for the supported categories below.

The Personal-plan profile targets only the China (Beijing) Token Plan authority.
After a credential is configured, onePix authenticates with
`GET /compatible-mode/v1/models`, derives the available model descriptors, and
merges the six reviewed native-only models that the OpenAI-compatible listing
does not expose. Realtime speech and embedding model families are excluded from
discovery. Other new model IDs returned by the service use conservative
capability inference. onePix exposes supported models through Direct and Agent
leases.

| Category | Reviewed implementation evidence |
| --- | --- |
| Text and reasoning | `token-plan-text.test.ts`, exact Chat Completions authority and sanitized usage |
| Vision | `token-plan-vision.test.ts`, task-owned image/video Data URLs |
| Image | `token-plan-image.test.ts`, exact multimodal-generation route |
| Video | `token-plan-video.test.ts`, HappyHorse submit/poll/cancel/recovery |
| TTS | `token-plan-tts.test.ts`, exact SpeechSynthesizer route and binary finalization |
| ASR | `token-plan-asr.test.ts` and `transcription-pipeline.test.ts` |
| Harness | `token-plan-responses-codec.test.ts`, `token-plan-managed-text.test.ts`, explicit renderer consent |
| Desktop profile | `provider-settings.test.tsx`, credential-driven refresh and separate Agent planning default |
| Model discovery | `token-plan-catalog.test.ts`, authenticated OpenAI-compatible listing plus reviewed native-only descriptors |
| aliQwen regression | `provider-settings-service.test.ts`, canonical `/compatible-mode/v1` accepted |

`token-plan:gate` is offline and deterministic. It verifies the supported
categories above. Current contracts reject removed model capabilities without
rewriting user configuration or media files.
