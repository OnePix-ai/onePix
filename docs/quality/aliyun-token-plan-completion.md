# Alibaba Cloud Model Studio Token Plan Personal completion record

Status: offline integration complete; realtime speech deliberately fail-closed.

The fixed Personal-plan profile targets only the China (Beijing) Token Plan
authority, accepts no editable origin or model identity, and is restricted to
interactive Agent leases. Direct tasks, custom backend use, and batch calls do
not receive this profile.

| Category | Reviewed implementation evidence |
| --- | --- |
| Text and reasoning | `token-plan-text.test.ts`, exact Chat Completions authority and sanitized usage |
| Vision | `token-plan-vision.test.ts`, task-owned image/video Data URLs |
| Image | `token-plan-image.test.ts`, exact multimodal-generation route |
| Video | `token-plan-video.test.ts`, HappyHorse submit/poll/cancel/recovery |
| TTS | `token-plan-tts.test.ts`, exact SpeechSynthesizer route and binary finalization |
| ASR | `token-plan-asr.test.ts` and `transcription-pipeline.test.ts` |
| Harness | `token-plan-responses-codec.test.ts`, `token-plan-managed-text.test.ts`, explicit renderer consent |
| Realtime speech | `token-plan-realtime.test.ts`; production model remains unverified until reviewed live evidence exists |
| Desktop profile | `provider-settings.test.tsx`, fixed 17-model preset and separate Agent planning default |
| aliQwen regression | `provider-settings-service.test.ts`, canonical `/compatible-mode/v1` accepted |

`token-plan:gate` is offline and deterministic. The separate
`token-plan:realtime:verify` command requires an operator-provided Personal-plan
key and writes only the fixed host/model, accepted event names, timestamp,
result, and an optional sanitized transcript digest. It never writes a key or
raw WebSocket frame. A successful live handshake still requires code review
before the realtime model can be marked verified.
