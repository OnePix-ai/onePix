# Provider display names implementation plan

User specifies the complete rule: Chinese suppliers use Chinese display names in zh-CN and English names in en-US; other suppliers retain one name. This is a presentation change with no provider identity/runtime/schema migration. Keep existing custom aliases and prior Agent Plan work intact.

## Design

Use one renderer-only provider-name catalog keyed by template ID, with provider-ID and known canonical-name fallback for catalog entries/activity details that do not carry a template ID. It records all 37 shipped templates; official brands without a Chinese product name (MiniMax, AiHubMix, RunningHub, EvoLink) retain their spelling while Chinese service descriptors may be localized. Do not infer geography from the endpoint (Alibaba's US endpoint still represents Alibaba).

Default aliases equal to canonical/localized provider names, including automatically numbered duplicates, localize for display. User aliases such as Production and 我的专线 remain verbatim. Locale changes do not call write APIs or rewrite stored profile/record names. New-profile suggestions follow locale, but language changes preserve manually edited alias/connection fields. Keep alias form values as user data; only default suggestions and presentation labels use localization.

All current surfaces: add supplier dropdown, profile row/actions, default model groups, direct capability selects, Agent model selects, plan review and process model-selection evidence. Model IDs and workflow/voice names remain untouched. Unknown/custom suppliers use their provided display name.

## Tasks

- [x] Write focused mapping/default-vs-custom alias tests plus live UI locale regression; observe failures.
- [x] Add localization/provider-names.ts with explicit catalog and pure display helpers; keep maps out of provider/runtime contracts.
- [x] Thread locale through grouping helpers, existing React surfaces and default alias suggestion without changing selection keys or triggering selection writes.
- [x] Check all 37 templates have explicit catalog coverage; document the complete bilingual inventory and same-brand exceptions.
- [x] Run affected name/form/settings/Agent selector/review/process/localization tests and TypeScript check; independent scoped review and diff check. No full E2E, packaging or release gates for this display change.

## Source checks

2026-10-27: existing provider catalog supplies stable template identities and canonical names. [MiniMax Chinese homepage](https://www.minimaxi.com/) uses MiniMax; [AiHubMix homepage](https://aihubmix.com/) uses its Latin brand; [Moonshot official homepage](https://www.moonshot.cn/) uses 月之暗面. No invented transliterations for shared brands.

## Completion

All 37 templates covered (15 bilingual service names, 22 shared brand names). Final 10-file/181-test regression passed; root TypeScript and diff checks passed. Independent name-identity collision finding fixed with red/green and reviewed clean. No runtime, provider-ID, credential, model-ID or storage migration. Full inventory and verification: ../reports/2026-10-27-provider-display-names.md.
