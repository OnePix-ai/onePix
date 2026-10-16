# 样式系统实施与验收记录

设计依据：[改造设计](2026-10-15-style-system-redesign.md)；实施计划：[八项计划](../plans/2026-10-16-style-system-redesign.md)；使用说明：[样式系统](../../style-system.md)。

主干基线：`d3c9a4bd8fbbfd5723516198c53dc4f6587963f9`。工作分支：`codex/style-system-redesign`。

## 实施范围

V2 排版、品牌、美术、镜头和组合预设共用现有 style owner、资源目录和媒体内核。历史 V1 只作为保留源解码，显式升级会保留原始修订和附件。任务采用单一规范选择，按精确修订解析任务/镜头覆写，计划和实际请求/产物回执相互绑定。

现有详情、任务样式弹层和预览框增加紧凑类型字段、可选高级槽位、用例/画幅和执行摘要。没有移动入口、增加创建向导或强制阶段确认。

本地参数有真实图层消费者：品牌颜色、字体和受控 Logo、排版文字和媒体区域、有限形状/透明度/边框。图片平移缩放与已有 cut/crossfade 使用现有时钟和合成合同。已有锁定运动、素材和音轨优先。

首期生成支持实际请求中的文字指导。模型端口能力合同及适配层映射明确独立风格参考容量为零、原生参数为空。未登记路径严格报告 unavailable/skipped，required 在调用前拒绝。美术/镜头生成样片尚未经过付费模型和双人观感评价；目录不宣称视觉匹配已通过。

## A1–A14 软件证据

以下为开发验证，不是 Candidate、可信发布或真实模型观感证据。测试名及路径可直接定位原始断言；不以 JSON/hash 差异替代像素和请求核验。

| 验收 | 软件证据 | 感知/宿主限制 |
| --- | --- | --- |
| A1 强调色真实生效 | `packages/media/test/composition-text.test.ts` 形状/边框/透明度像素；`packages/resources/test/style-profile-compiler.test.ts` 角色绑定 | 不修改原媒体配色 |
| A2 固定 density | compiler 与 `apps/desktop/test/renderer/style-asset-editor.test.tsx` 不适用状态 | 允许的流式布局另行消费 density |
| A3 长文本/Logo/画幅 | `apps/desktop/test/utility/style-system-acceptance.test.ts` 原生 Chromium 测量、FFmpeg 输出、Logo 红绿像素、三画幅 | 输出参数和字节由原始回执校验 |
| A4 三种布局 | 同一原生验收及 `packaged-resource-inventory.test.ts` 媒体/文字几何、背景像素差异 | 使用同一用例来源，未替换输入骗取差异 |
| A5 三类美术 | `packages/pipelines/test/standard-produce-assets.test.ts` 实际端口收到摄影/水彩/线稿指导；Asset 动画与回执另有直接回归 | 真实模型画风未评估 |
| A6 镜头 | `packages/application/test/resolved-style-plan.test.ts` 静止/移动/锁定/转场；三镜头验收的真实请求与作品运动字段 | 本地图片运动与视频摄影机指导分开 |
| A7 双人三镜头 | `standard-produce-assets.test.ts` 两个锁定人物引用逐镜头保持，原 dialogue 音轨和 270 总帧保持，TTS 零调用 | 感知身份、口型和连续性未评估 |
| A8 只改字幕 | 同一 compiler/scene/composition 服务只接收已有媒体，不拥有生成端口；真实本地预览没有模型调用；原生 Logo/文字与源媒体摘要独立核对 | 沿用原作品已有媒体授权 |
| A9 required 不支持 | `resolved-style-plan.test.ts` 参考/native 不支持先抛错；请求/连续性测试拒绝覆盖原角色引用 | 不自动换模型或加调用 |
| A10 执行/视觉分离 | `apps/desktop/test/utility/style-execution.test.ts` 精确请求、模型快照、产物路径及回执；summary/history/renderer 检查 | 视觉始终 not-assessed |
| A11 固定/恢复 | `creation-style-binding.test.ts`、`pipeline-style-choice.test.ts`、`system-style-preparation.test.ts`；预览缓存保留原始操作/任务/UNKNOWN | 原始失败证据保留，不刷新预算 |
| A12 原工作流 | `creation-live-stage-policy.test.ts`、`standard-planning-stages.test.ts`，任务选择器与 source composition 回归 | 未新增审批步骤 |
| A13 浏览无付费 | `packages/persistence/test/style-preview-case-store.test.ts` 和原生 case/restart 缓存测试，缓存读取无新任务/文字捕获，主目录 availability 不变 | 本地首次显式生成消耗受控本地预算 |
| A14 共用内核 | Desktop 入口 facade 复用 node-engine、application、pipelines 的相同解析/投影/请求服务，CLI 沿用同一服务 | 无本地渲染宿主时返回不可用；未运行完整 CLI/Electron E2E |

## 验证记录

- 领域/编译/媒体核心 109/109，包含真实媒体合成；默认原始预览与缓存重启原生测试各通过。
- 安全升级 owner 2/2、renderer 4/4、settings 实际操作 1/1；迁移/品牌色/编译相关组合 25/25。
- 执行摘要/历史/回执相关 44/44；管线合成和最终输出 84/84；保留 V1 重新解析及实际 styled compose/restart 4/4。
- 相同媒体字节在不同镜头路径的原始出版绑定 24/24；显式能力记录与实际生成直接回归 72/72。
- 高级选择器和 source composition 15/15；双人三镜头三类美术样例 3/3。
- 原生 21 场景全部通过（42 次真实 Chromium 文字捕获），532.41 秒；同用例源媒体保持，Logo 像素和三套背景均断言。证据目录：`test-results/style-system-redesign/7fb34528-d20a-4926-abba-1c1752c40de3/manifest.json`。
- 最终直接回归 170/170；领域/编译/升级/UI/能力回执补充检查 34/34；严格 TypeScript 检查通过。
- 独立整分支审查：无 Critical / Minor；两项 Important（组件锁定预检、仅覆写组件时默认继承）已在同一轮修复。8 种锁定冲突及默认美术丢失共 9 个失败用例复现后修正，增加调用前零模型调用、合成端清空保护、默认有效/失效的共享加载路径回归。修复后 195/195 直接回归及严格类型检查通过；最后任务验证结果在完成后补入。

未主动执行完整 E2E、打包、Release Hardening、Agent Creation、性能、稳定性和供应链门禁：本任务采用仓库规定的变更感知任务验证；只有其升级时再执行。没有付费样片预算，因此没有模型视觉质量结论。

## 执行决策

- 使用可写仓库中的隔离功能分支：托管 worktree 位于本任务可写根外；代价是目录共享、以分支和原始任务身份隔离。
- 用户已明确授权持续实施到结束，按现有设计连续执行；不增加第二次计划许可。结果保留为可审查且未合并的提交。

独立审查未评判真实模型观感、身份与口型：没有授权付费样片，仍保留为未评估；代价是软件执行通过不能证明真实模型视觉质量。无延后的小问题。

集成补充：生产装配的延迟端口补齐风格计划/回执转发，代理返回 Required 端口防止以后遗漏；77/77 定向回归、实际 Agent 审批生成与 Asset 完成/取消/中断恢复 E2E 2/2 通过。成功任务结果包含精确 root、plan_digest、原始合成回执及 not-assessed 样式执行报告。

美术/镜头采用共享来源验证策略，保留原始验证回执且不要求排版任务；UI 不再展示误导的本地排版框。相关 26/26 回归、原默认 native 渲染/取消/恢复 1/1、类型检查通过。包合同在新构建下完整通过 516 项（1 项平台跳过），静态架构审计通过；390px 控件数量断言按新增筛选/创建方式更新，保留全部高度、边界及无溢出断言。最终结果以最后任务验证报告为准。
