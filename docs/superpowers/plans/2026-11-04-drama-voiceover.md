# 配音叙事 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 在现有短剧架构中完成无需 RunningHub 的多人同框及卡通/写实动物配音叙事闭环。

**Architecture:** 显式 voiceover 路线选择无口型首帧视频，原 TTS 及实测时钟驱动字幕和最终音频。快照与回执冻结模式，原精确驱动路线保持严格。首期一台词一个 production shot，三镜头 A/B/A 同框对白。

**Tech Stack:** pnpm workspace、strict TypeScript、Zod、原 PipelineRunner、Chromium、FFmpeg。

**Spec:** `docs/superpowers/specs/2026-11-04-drama-voiceover-design.md`

## Global Constraints

- 保留现有页面导航、布局、短交互路径和一键生成，不新增强制评审。
- 所有生成复用原 admission、任务租约、provider snapshot、核算、幂等、原始回执与确定性媒体内核。
- 资产、角色、台词、声音和参考媒体的任务/类型/摘要/权限检查继续生效。
- voiceover 不宣称精确口型、动作匹配、情绪可控或商业效果；不静默降级精确请求。
- 不修改或删除用户源文件、生成媒体和 UNKNOWN 任务，不使用旧 runtime。
- 使用 pnpm、strict TypeScript 和带版本的 Zod schema；新行为遵循 TDD。

## Review Focus

- 动物 TTS 与同框非说话角色不能被旧 human-only guard 误拒，也不能冒称 human 绕过能力授权。
- 快照、recipe 与视频回执的模式不一致，或缓存含 driving audio，必须拒绝。
- 供应商视频自带音频不能混入成片；A/B/A 规范音色、样本与字幕必须保持原绑定。
- 原 native/postprocess 路线不得因新增 voiceover 而扩大精确能力或自动降级。
- 修改、恢复、跨集复用与 Agent 规划应保留原模式，不依赖当前 UI 选择或未保存供应商配置。

---

### Task 1: 输入、能力与冻结模式

**Files:** `packages/application/src/creation/production-input.ts`、`packages/application/src/creation/production-snapshot.ts`、`packages/domain/src/episode-production.ts`、`packages/node-engine/src/internal/utility/short-drama/capabilities.ts`、`snapshot-production.ts` 及相关 application/native 测试。

- [x] 先写多人同框/真实 animal 类别的 voiceover 准入与快照测试，包含旧精确路线、错台词/音色及模式篡改反例。
- [x] 运行最小测试确认 RED：新模式不被接受或旧单可见角色限制被触发。
- [x] 最小实现显式模式、无口型 capability 编译与原始输入到快照的模式保留。
- [x] 运行直接回归确认 GREEN，保持一镜头一句的字幕契约和原音频时钟。
- [x] 与最终 review 修复一起形成原子提交，不单独提交 enum/消费者的中间态。

### Task 2: 视频生成、回执与合成闭环

**Files:** `packages/application/src/creation/drama-video.ts`、`packages/node-engine/src/internal/utility/short-drama/video-production.ts`、`video-owner.ts`、`evidence-readers.ts`、`final-sources.ts` 及相关视频/恢复/合成测试。

- [x] 先写 voiceover 只传首帧、无驱动输入、保留规范对白回执与丢弃 provider 音频的失败测试；覆盖 silent/native/postprocess 未变化。
- [x] 运行最小测试确认 RED。
- [x] 实现按冻结模式选择视频路径，补齐缓存、重启读取及最终来源检查；保持实际说话角色、音色、artifact 和时钟绑定。
- [x] 直接回归确认 GREEN，检查修改与复用消费者，不移除不相关身份校验。
- [x] 与最终 review 修复一起形成原子提交，不单独提交 enum/消费者的中间态。

### Task 3: 现有供应商与 Agent 接入

**Files:** 新建 `packages/provider-adapters/src/token-plan/production-capability.ts`，修改 Token Plan `registration.ts`、其注册/能力测试、供应商源码治理归属清单；修改 `packages/agent-contracts/src/session.ts`、`packages/node-engine/src/internal/utility/agent/runtime-factory.ts`及目录测试；修改 `packages/agent-runtime/src/creation-adapter.ts`、`openai-agents-planning-adapter.ts` 及对应规划测试。

- [x] 先写 Token Plan Wan3 有界无口型 production route、当前参考图 image production route，以及 Agent 能获得真实 route_id/subjects/lip_sync/duration 与 voiceover schema 的失败测试。
- [x] 确认 RED 后在 Token Plan 注册实现仅无口型的已验证视频映射与受支持参考图映射，使用 exact aliyun-token-plan adapter 和 retained model.version；未知/旧 text-only descriptor 不获得额外能力。
- [x] 规划指导保持一台词一镜头，未明确要求口型时可选 voiceover；精确要求不得静默降级。
- [x] 运行供应商参数、capability、规划直接回归确认 GREEN；沿用现有界面。
- [x] 与最终 review 修复一起形成原子提交，不单独提交 enum/消费者的中间态。

### Task 4: 工程与真实验证、独立 review

**Files:** `apps/desktop/test/utility/drama-creation-flow-fixture.ts`、相关短剧试拍测试、新质量记录 `docs/quality/2026-11-04-drama-voiceover-validation.md`。

- [x] 在真实媒体宿主运行人类双人、卡通动物、写实动物 A/B/A 同框工程闭环；核对实测音频、字幕、最终音轨及回执恢复。
- [x] 使用保存供应商进行有界真实验证，不重放 UNKNOWN 请求；记录实际调用和未验收的视觉/口型部分。
- [x] 运行最终受影响回归、strict TypeScript 与开发构建；不重复无关全量/发布门禁。
- [x] 独立 review 全部差异，修复重要问题并重跑受影响检查。
- [x] 更新验收记录，按持续授权原子提交、合并主干和推送；集成结果以本次 Git 提交及远端 main 核验，不打包安装。

#### 真实路径发现的恢复缺口（Task 4）

- [x] 复现被拒 pipeline 提案已存日志却不可读取，以及 nested 重复只读停止原因未被状态机接受。
- [x] 原失败 observation 仅附 locator，按精确序号及同任务已失败 action 证明提供原提案的现有有界历史分页；pending/unknown/succeeded 不开放，不授予执行权限。
- [x] idle 且已有 command 回复的 nested lane 可按 repeated_success_no_progress 正常关闭；保留外层状态、累计调用与额度。
- [x] 执行直接回归、独立 review，使用原任务/原预算继续真实生成。旧失败发布记录保留；修复后的文件发布另以原媒体验证。
