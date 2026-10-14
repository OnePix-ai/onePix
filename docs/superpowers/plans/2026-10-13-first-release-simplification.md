# 首发运行契约精简 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 按用户批准的审查结果删除旧数据读取、恢复、迁移和 UI 回退，并减少任务列表重复读取。

**Architecture:** Desktop 与 CLI 共用一个当前存储布局，旧目录保持原样但不接入当前运行时。当前资源、任务、配置及技能只使用一个有效契约；当前授权、回执、CAS、文件安全和确定性管线约束不变。JSON 产物保持真实来源，列表只使用可重建的派生缓存。

**Tech Stack:** pnpm workspaces、严格 TypeScript、Zod、Vitest、React、Node.js。

**Spec:** 本会话 2026-10-13 精简审查及用户“好，按推荐实施”；AGENTS.md。

## Global Constraints

- 未发布产品不要求旧格式兼容；不删除用户素材和已生成媒体，不修改仓库外旧源码。
- 不大改布局，不移动样式、知识、记忆、技能入口。
- 保留无强制审批的一键成片、规划批准后连续执行、交互式阶段确认。
- 保留当前任务重启恢复、授权与付费调用回执、防重复执行、CAS 和 Native 文件边界。
- API 供应商协议和第三方 PDF 的 legacy 构建不属于旧产品兼容层。
- 最小针对性测试；最终代码确定后运行一次 pnpm verify:task，按其升级结果执行，不额外重复发布门禁。
- 当前工作树已有上一轮完整升级的未提交改动；不重置、不混入无关提交。记录本轮修改前文件用于独立审查。

## Review Focus

- Desktop 和 CLI 必须指向同一个当前目录，旧目录损坏不能阻止新任务启动。
- 移除旧状态围栏必须先隔离存储，不能使旧授权或付费回执重新进入当前任务。
- 技能格式统一必须保留内置管线绑定、输入输出模式、执行权限和原始包校验。
- 列表缓存必须看见另一个仓库实例的增删改，搜索投影更新不能丢失或污染其他任务。
- 精简旧兼容测试不能删除当前管线确定性、文件边界和失败恢复的覆盖。

## Task 1: 当前存储边界

**Files:** packages/node-engine/src/internal/shared/onepix-user-data-layout.ts；Main/Node bootstrap；creation-state-retirement 调用、导出、围栏；apps/desktop/test/onepix-user-data-{layout,bootstrap}.test.ts。

**Interfaces:** 当前 config/data/cache 使用 .onepix/runtime-v1；全局 workspaceRoot 保持 .onepix/data/workspace，用户项目和媒体源文件原样保留。Desktop/CLI 共用布局函数。

- [x] 测试：在旧目录写入损坏配置、任务和归档状态，当前启动仍成功且旧文件字节不变；布局路径指向当前命名空间。
- [x] Run: pnpm exec vitest run apps/desktop/test/onepix-user-data-layout.test.ts apps/desktop/test/onepix-user-data-bootstrap.test.ts；先看到旧布局失败。
- [x] 改当前布局与目录准备，删除两处 startup retirement 和旧状态围栏及专属测试；保留当前原始授权缺失/损坏的拒绝。
- [x] 同一直接回归集合通过，记录到 ledger。

## Task 2: 资源与历史旧入口清理

**Files:** ResourceSettingsRecovery、四个 Workbench、settings-resources 协议、settings-recovery 服务、assembly 旧仓库、history-repository、legacy-history/importer、history UI 和 export。

**Interfaces:** 设置只提供当前资源操作；历史只从当前 run.json 和当前 JSON 产物构建。

- [x] 测试：只有 metadata/storyboard 的旧目录不出现在历史；当前任务正常显示；资源旧恢复动作被拒绝，当前编辑/克隆/Agent 修改仍工作。
- [x] Run 最小 history-repository 与 settings contract 回归；先失败。
- [x] 删除旧恢复协议、UI、仓库接入和旧历史读取/导入/分类，保留当前资源生命周期、媒体文件及历史删除安全边界。
- [x] 直接回归通过，记录到 ledger。

## Task 3: 当前管线和配置契约

**Files:** 五个 application compatibility/legacy 与 pipeline definition/services；provider snapshot、settings service/catalog、workflow/direct-media bindings；相关契约测试。

**Interfaces:** 管线只接受当前 V2 输入；provider 配置只接受当前 V6；任务绑定只接受各自当前版本，保留同版本重启恢复。

- [x] 测试：旧输入/配置/任务绑定不被恢复；当前模型选择、配置创建、检查点恢复和付费调用去重正常。
- [x] 运行最小失败集合。
- [x] 删除迁移函数及恢复注入、旧检查点投影；当前配置创建直接生成当前 profile，旧断言换为当前契约拒绝测试。
- [x] 运行直接回归，记录到 ledger。

## Task 4: 统一技能包

**Files:** resources/skills 与 skills-v2、compile-agent-skills、skills bundle/registry/compatibility、compiled-skills、planning-methods、内置技能系统投影和相关测试。

**Interfaces:** 每个内置/自定义技能直接拥有当前包；管线规划元数据为包内当前类型数据，不再来自 manifest-v1 的投影。

- [x] 测试：当前包保留管线绑定/权限和输入输出契约；编译与实际加载只需单一来源；篡改原始包仍被拒绝。
- [x] 运行最小技能失败测试。
- [x] 将内置源转换成原生当前包，删除投影分支和旧清单来源，调整编译、加载、系统资源及规划消费。
- [x] skills:check 与直接回归通过，记录到 ledger。

## Task 5: UI 和无调用模块

**Files:** ProjectTree/ProjectSidebar、task-session/reconcile、LayeredResourceResolver、legacy-template-import、公有导出、兼容脚本与对应旧测试。

**Interfaces:** preload taskSession 必需；保留当前资源加载器及安全路径检查，删除无生产调用模块。

- [x] 当前项目树/搜索测试使用真实当前 API；缺失旧 API 不再触发旧流程。
- [x] 删除旧列表回退、旧模板 DSL、旧会话补建、旧分层解析器及专属测试与门禁。
- [x] 更新旧格式专属 coverage 映射，不批量刷新当前 golden，直接回归通过。

## Task 6: 任务列表读取

**Files:** task-session-store、task-session-pages、ProjectTree/Sidebar、对应存储和 UI 测试。

**Interfaces:** JSON 会话与搜索投影为真实来源；仓库实例缓存以每次读取并验证的记录 digest 复用解析结果；Native 和文件校验照常运行。后端原始文件读取仍为 O(N)。前端首次只获取一页，现有列表内继续加载。

- [x] 测试：分页不反复解码所有记录；跨实例新增/更新/删除失效；搜索消息变化可见；错误和取消仍可恢复。
- [x] 最小失败集合，缓存不得绕过 Native 身份和文件一致性边界。
- [x] 实现按页消费及有界派生缓存，保留 cursor 验证和确定性排序。
- [x] 直接回归通过，记录到 ledger。

## Task 7: 审查与最终验证

- [x] 类型检查和影响范围测试；移除旧测试依赖，不改变当前真实要求。
- [x] 一次独立整体验证审查，本轮修改前快照对比当前代码；重要问题以 RED→GREEN 修复。
- [x] 已执行完整 task 验证并保留 LOCAL_FAIL；按用户确认的最小回归策略补测清单、最新代码直接集合、构建、布局及受影响 E2E，未再重复约 93 分钟的完整套件。补充开发验证通过，非 Candidate / 发布证据。
- [x] 完成范围、可见变化、旧目录处理与验证结论已整理，见补充验证记录。


### 最终实施与验证记录

本轮六项首发精简任务已完成；后续回归同时修复 Native 并发锁创建、源文件校验退出顺序及长创作消息 / 连续反馈的运行权边界。现有布局和三种创作模式保持，原素材与媒体不清理。

补充记录：`.superpowers/sdd/2026-10-13-first-release-simplification/supplemental-verification.md` 和同名 JSON。当前分批 E2E 共 49 项通过、5 项按原条件跳过；布局 21 项通过；最新类型、构建、会话 / 运行权 / IPC 93 项直接回归通过。原始完整 verifier 失败报告保持原样，遵从用户选择，不再次重跑完整单元套件或新增发布门禁。
