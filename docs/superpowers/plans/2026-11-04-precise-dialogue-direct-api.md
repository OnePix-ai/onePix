# 精确短剧对白直连 API 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有短剧 Skill/固定管线中，以设置内 provider 的真实 API 完成双角色同框 A/B/A、人类及卡通/写实动物精确对白，并补齐已确认的接线和恢复缺口。

**Architecture:** 复用现有 `short-drama` Skill、production snapshot、样本时钟、PipelineRunner、任务 JSON 和媒体内核。只为真实 API 所需的具体输入/回执补类型化接口，不创建通用配方、自由编排或 GPU 宿主。P0 先决定可调用路线，之后才展开对应多角色合同改造；没有可用执行端时保持效果未通过，先完成不依赖它的可靠性修复，不用 mock 冒认完成。

**Tech Stack:** pnpm、strict TypeScript、Zod、Vitest、现有 Electron/Chromium/FFmpeg 宿主。

**Spec:** `docs/superpowers/specs/2026-11-04-precise-dialogue-iteration-design.md`（已批准）。

## Global Constraints

- 沿用现有产品导航、布局和短交互；首轮短剧从对话入口覆盖 direct/plan_review/interactive，不新增手动短剧表单。
- 一键生成无强制评审；计划批准后按原范围执行；交互按所选阶段策略。
- 保留源文件、媒体、旧回执及失败事实，不清除 UNKNOWN，不重置原任务预算。
- 不新增 RunningHub/ComfyUI 依赖、通用配方、任意脚本、对象存储或自部署推理平台。
- 初始范围为两个可见角色、同一时刻一名发言者；主镜 A/B/A，另两反应镜头；三类分别验收，中英文。
- 真实验证上限依 spec §8.2：视频/口型 30 次且请求时长合计 300 秒；TTS 30、图像 30、规划与辅助分析合计 60。原任务更严限制优先。
- 源码改动 test first；最终改动后跑受影响回归。工程测试与真实效果分别报告，不默认跑全量/打包/发布门禁。

## Review Focus

- API 没有多角色/动物外部音轨输入：应在付费前指出具体缺口，不能改成旁白冒认成功（Task 1、3）。
- 已付费媒体落盘但上层回执尚未保存时崩溃：按原 call/job 恢复，不再生成（Task 2）。
- Skill 新方法未加载或系统指令仍强拆镜：实际规划和执行输入应保留连续同框 A/B/A（Task 4）。
- 改 A 台词长度使 B 的位置改变：重编受影响时钟、驱动和字幕，不能沿用旧质量证据（Task 3、5）。
- 输入目标正确但输出身份互换/听者串嘴：按输出摘要和冻结验收表判失败或未通过（Task 5、6）。

---

### Task 1: P0 provider/API 可行性闸门

**Files:** 只读现有 provider registrations/production capability、既有安全配置检查结果；创建 `docs/quality/2026-11-04-precise-dialogue-validation.md`；具体 API 接线文件在确认接口后补入本计划，不能先假定模型仓库即 API。

**Interfaces:** 消费原 provider/model/profile 与 production capability；输出真实协议支持矩阵（主体/角色数/音轨/目标/上传/时长/费用/恢复）及 P0 放行/缺口结论。

- [x] 核对最新 main、隔离工作树与依赖；不覆盖其他工作树。
- [x] 只读检查现有 provider 与官方 API，记录支持证据及未知；不输出明文凭据。
- [ ] 对可调用候选先写协议拒绝/上传/时基测试，跑 RED，再接最小 adapter/owner；无可调用 API 则先记录外部前置条件，不伪造输入映射。
- [ ] 原授权/预算内提交有限真实探针；三类分别留原 job/请求/媒体和结果，未生成的保持未覆盖。
- [ ] 冻结正式验收表后才放行对应主体的 Task 3–6 实际执行路径。若需要新增 provider 凭据，使用现有设置，继续完成不依赖其凭据的 Task 2。

### Task 2: direct media 结果到上层核算的持久交接

**Files:** `packages/provider-adapters/src/direct-media/{task-bindings,async-runtime,contracts}.ts` 及其窄出口；相关 native provider recovery/原 accounting 适配（通过 `rg` 找现有 owner，禁止新建另一份账本）。测试 `packages/provider-adapters/test/{direct-media-task-bindings,direct-media-async-runtime}.test.ts` 与 `apps/desktop/test/utility/creation-provider-accounting.test.ts`/直接 recovery 回归。

**Interfaces:** 保留既有 `DirectMediaTaskRecovery`、`DirectMediaTaskCompletion`、原 call/请求/快照身份；在同一任务 JSON 内提供可认证的终态交接，供原调用恢复上层结果。接口增量须先写入本计划/ledger，避免多个 owner 各自猜测。

实际接口增量：`DirectMediaTaskOutputOwner={task_id,call_id,request_digest,provider_snapshot_digest}` 仅由原生核算 owner 提供；`DefaultDirectMediaTaskBindingStore.withOutputHandoff(owner,operation)` 限定交接归属。`DirectMediaTaskSubmissionInput=Omit<DirectMediaTaskBindInput,"external_task_ref">`；原存储新增 `reserveSubmission(input)`、`acceptSubmission(reservation,bindInput)`、`releaseSubmission(reservation)`，本地 reservation 只证明容量，不证明远端 job。`acknowledge({identity,request_digest,output})` 仅在原调用结果/结算持久化后清理；`DirectMediaTaskRecovery` 保留经过验证的 completed output 及原请求身份。所有入口复用现有 JSON/字节/节点限额。队列保留入队异步上下文；通用 lease restore 与核算专属恢复分别选举候选。无既有授权的 UNKNOWN 图片仍拒绝重发，不增加新恢复权限。

- [x] 写测试复现媒体完成后、accounting 结算前崩溃，证明 binding 丢失造成不可恢复。
- [x] 跑最小测试确认 RED；实现最小持久交接及原 call 恢复，不保留密钥/敏感签名 URL，不放宽原授权。
- [x] 加故障反例：交接写入失败、跨任务/快照/请求交换、取消迟到、缺媒体；不能删除最后恢复身份或重发 UNKNOWN。
- [x] 跑绑定/异步和直接宿主恢复回归，独立 review 后提交。

### Task 3: 真实 API 确认可表达后的对白合同与 consumer 升级

**Files:** `packages/domain/src/episode-production.ts`；`packages/application/src/creation/{production-input,production-snapshot,drama-video,drama-document,drama-final-document,production-capability-plan}.ts`；`packages/model-ports/src/generation/video.ts`；既有 node-engine short-drama owner、media 字幕消费者及其相邻测试。

**Interfaces:** 保持 Screenplay 台词唯一来源与现有 `PerformanceDrivingAudioReceiptV2`；用具名受限的逐句/角色实例/目标绑定替换单一说话者权威；输出同镜逐句字幕和多角色来源回执。具体口型 API 端口及字段以 Task 1 的实际语义为依据，在开始源码改动前补充文件与签名。

- [ ] 写 A/B/A 一镜、独立角色音轨/静音、逐句字幕与错目标失败测试，最小 RED。
- [ ] 按生产输入→快照→驱动→模型请求/回执→字幕/最终来源→冷读顺序接通全部消费者；不只删除限制。
- [ ] 复用已有时钟与 `preparePerformance`；后端派生采样/帧率带映射，最终用原 48kHz 规范声音。
- [ ] 更新 caption 测量/合成/质量/修复/文字编辑及共享 series 读取；同步版本并保留历史媒体只读事实。
- [ ] 跑受影响单元、类型检查和直接 native 媒体闭环；独立 review 后提交。

### Task 4: 固定 Skill、Agent 指令与 provider 接线

**Files:** `resources/skills/short-drama/{SKILL.md,skill.json}` 及必要引用、既有 compiled Skill；`packages/agent-runtime/src/{creation-adapter,openai-agents-planning-adapter}.ts`；`packages/node-engine/src/internal/utility/resources/planning-methods.ts`；Task 1 选定的现有 provider adapter/registry。

- [ ] 写实际规划保留同镜多句、主 Skill 关键规则与必要引用精确加载的失败回归。
- [ ] 同步两套固定指令与 schema/意图投影；只对已验证路线允许新合同，不让未知模型自行宣称支持。
- [ ] 复用 settings provider 的原凭据/并发/超时；补真实上传、可信拒绝凭据和 failed/UNKNOWN 结算；不新增服务配置中心。
- [ ] 编译现有 Skill 并检查一致性；跑规划/资源方法/所选 adapter 的直接回归，review 后提交。

### Task 5: 输出目标验证与有界修订

**Files:** 现有 `short-drama/voice-revision.ts`、目标/assessment 及原修订 owner，相邻 tests；如后端能定向修复才增加实际 media 内核有界 mask 合成操作，不做通用编辑器。

- [ ] 写输出目标绑定实际视频摘要、身份交换/听者串嘴、不确定目标测试；输入 track 不能作为输出认证。
- [ ] 写目标/区间修订的锁、旧 revision、原 allowance 与 host 推导依赖失败测试；实现最小专用修订路径。
- [ ] 覆盖改 A 长度导致 B 时钟/驱动/字幕失效，保留无关媒体/音轨；不把整镜重做称为局部修复。
- [ ] 跑直接回归和必要实际媒体操作测试；独立 review 后提交。

### Task 6: 三模式与真实成片验收、最终独立 review

**Files:** 现有 `apps/desktop/test/utility/short-drama-pilot.test.ts`/flow fixture 与相关模式测试；质量报告、实际验证脚本保留在现有 ignored release 目录。

- [ ] 九组合工程主流程（3 类 × 3 模式），另保留原手动任务入口/播放全屏/导出回归；controlled provider 不计真实效果。
- [ ] 在原总额度内完成三套代表性真实作品、重复/修改及混合主体探针；缺 API/未达标则保持未通过并指出外部前置条件。
- [ ] 对冻结事件表逐项检查；canonical 音频与有损编码/延迟分别验证，保存真实结果原身份和未覆盖项。
- [ ] 最终源码后重跑受影响检查、strict TS 与开发构建（跨模块风险）；独立 whole-branch review，修复重要问题并重验。
- [ ] 按实际完成范围更新报告与计划；不把媒体生成、工程通过或代码提交冒认为全目标验收。主干合并/推送及安装包按交付授权执行，不在未完成时提前集成。

## Execution state

- 2026-11-04：用户已批准实施；当前隔离工作树 `codex/video-flow-coverage`。已 fetch，`origin/main` 与代码基线一致，当前分支仅领先四次方案文档提交，无主干源码变化需要合并。先执行 P0 与独立恢复修复；后续合同改造必须服从实际 API 闸门。
- P0 清点及候选调研完成：用户确认没有其他已开通 provider；原 Token Plan 没有已证实的双角色/动物精确驱动 API。推荐优先接 WaveSpeed LongCat1.5 Multi、同账号 InfiniteTalk Multi 备用；新账号/凭据/额度及实际三类效果尚未就绪。没有真实生成/上传调用，不把调研完成标成 P0 效果通过。详见质量报告。
- Task 2 完成三轮独立复审修正：持久交接、原请求身份、真实 JSON 容量/并发预留、精确产物 ID、外层 lease 与快照保留分离、队列上下文和未发送/已观察 job 的取消边界均有回归。控制者在最终源码上重新验证 15 个直接受影响套件、445 项全部通过；strict TS 无诊断，桌面开发构建及 19JS 检查通过，独立复审无未解决 Important。此为独立恢复修复交付，不代表精确对白功能完成。
- Tasks 3–6 尚未执行：受 P0 真实接口/账号闸门约束，不是已交付功能；也没有新增 WaveSpeed 设置模板或 adapter。待可调用 API 就绪再以该真实协议补具体端口和原设置适配，不需用户选择工作流。
- Task 2 独立源码提交为 `05c9401f`；保留当前分支继续 P0，不将尚未完成的精确对白整体合并主干。
