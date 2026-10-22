# 资源管理闭环开发验证

日期：2026-10-23。基线：`9b34f551`。工作：`codex/production-loop` 独立工作树。此记录是开发验证，不是 Candidate 或可信发布证据；本轮不打包或替换已安装 App。

## 验证范围

| 检查 | 结果 |
| --- | --- |
| 回执真实性、原流程路由、资源详情/历史、工具策略、模型指引和语言边界（12 个直接文件） | 198 通过 |
| Authoring、原始意图、纯管理存储与原操作 wrapper | 38 通过；最终窄化权限拒绝后 6 项直接回归通过 |
| 统一发现、真实 action stage、中文相关记忆与重启/新任务引用 | 发现 4 项、真实 Creator 1 项通过；源加载与样式组合直接回归 37 项通过 |
| 素材契约、不可变版本、CAS、生命周期、引用保留与纯读取 | 基础 52 项；最后恢复名称修改后的直接集 28 / 17 / 5 项通过；发布边界独立审查修复后 18 项通过 |
| 真实 Creator/Main/native 全局维护、默认 broad global-write=false、源撤销 | 2 项通过 |
| 真实 Creator/Main/native 复制、元数据/媒体替换、归档恢复、重放、旧/新版本、真实来源任务历史删除 | 1 项通过（202.29 秒），未调用供应商 |
| 一键与规划配置：保存→同请求重放→回执→重新打开→新任务读取；普通创作不能自行保存 | 各 1 项通过 |
| 阶段交互配置及等待评审中的长期记忆保存 | 1 项通过（101 秒）；沿用原评审 continuation，禁止生成/确认媒体 |
| 严格 TypeScript 与桌面 build | 最终审查修复后均通过 |
| 独立审查 | 发现/authoring/回执专项已通过；素材发布边界修复专项复审与全分支最终审查中 |

首次三模式运行中一键/规划各通过；阶段交互夹具错误地新建评审 continuation，被正确拒绝。改用真实 UI 延续原评审的方式后，单独复验通过；未修改媒体生产行为来绕过拒绝。

三镜头夹具包含 Alice/Bob、一个咖啡馆场景；模型为确定性 fixture。测试断言维护不会调用 kernel、渲染、供应商快照或付费评测，保存不自动修改当前作品绑定。知识经真实 owner 验证/索引后，由重新打开的 JSON 存储和新任务读取，未用助手文字替代真实提交。

复现入口：`pnpm exec vitest run` 后接 `apps/desktop/test/utility/resource-management-loop.test.ts`、`asset-maintenance-entry.test.ts`、`resource-authoring.test.ts`、`creator-mutation-admission.test.ts`、`resource-management-intent.test.ts`、`creation-resource-receipts.test.ts`、`settings-asset-detail.test.ts`、`resource-restore-request.test.ts`；界面与发现相关用例见相应 `apps/desktop/test/renderer` 和 utility 目录。类型与构建命令为 `pnpm typecheck`、`pnpm --filter @onepix/desktop build`。

## 未执行的检查及原因

- 未调用真实或收费供应商：本次改变的是确定性本地资源管理，不改变视频生成或模型供应商适配；测试通过禁止调用的端口验证这一边界。
- 未运行全部仓库测试、完整 E2E、性能/稳定性、Release Hardening、Agent Creation、供应链门禁：按 AGENTS.md 运行受影响模块及直接回归；跨模块风险额外由真实 Creator/native 测试、严格类型、桌面构建和独立 review 覆盖。
- 未生成安装包或覆盖本机 App：本轮未提出新的打包安装请求。
- 未修改真实用户库、源文件、媒体或供应商配置；所有写入验证使用临时隔离根目录。
