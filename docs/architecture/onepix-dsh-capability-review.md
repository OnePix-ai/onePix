# onePix 可复用的 DSH 通用能力

**第一批已覆盖历史引用、长对话定位、版本对比、图片与轨迹查看、凭据遮挡和任务恢复。** DSH 提供通用交互，onePix 负责项目权限、版本验证和生产状态。

本次按 [onePix 的依赖清单](../../packages/dsh-integration/package.json)、[客户端注册表](../../packages/dsh-integration/src/client/registration.ts)、[运行时装配](../../packages/dsh-integration/src/host-services.ts) 和 [DSH 0.3.0-rc.4 能力目录][catalog] 逐项比对。另查了后续两个版本的发布说明。下文保留调研时的成本判断，实际接入范围见[第一批接入范围](#第一批接入范围)。

## 已经接入的部分

| 领域 | onePix 使用方式 | 后续边界 |
| --- | --- | --- |
| 桌面 | 原先注册 9 个客户端模块，覆盖主题、布局、侧栏、快捷键、渲染、插槽、基础控件、会话和通用设置 | [会话组件](../../packages/dsh-integration/src/client/chat.tsx) 和 [输入框](../../packages/dsh-integration/src/client/composer.tsx) 由 onePix 传入内容和动作。仅安装某个 DSH 包不会自动显示整页功能 |
| Agent | 已接入 Agent 循环、工具注册、权限、自动审查、子 Agent 协作和技能发现 | [对话驱动](../../packages/node-engine/src/internal/utility/task-session/conversation-driver.ts) 从 onePix 任务记录建立请求。审批、模型预算、生产状态和恢复由原服务核验 |
| 搜索和记忆 | [历史查询](../../packages/dsh-integration/src/session-search.ts) 使用 DSH 检索能力。[项目检索](../../packages/node-engine/src/internal/utility/task-session/creation-session-search.ts) 限同范围最近 50 个智能任务，每个最多 200 条公开消息，显式项目决定最多 16 条 | [侧栏和归档搜索](../../packages/persistence/src/task-session-store.ts) 按名称、任务 ID、最近一条用户消息匹配。这里还没有历史全文定位。归档不改变已有的项目读取权限或记忆偏好 |
| 网页、文件和语音 | 已有 [DSH 网页搜索和获取](../../packages/dsh-integration/src/web.ts)、[本地听写](../../packages/dsh-integration/src/voice/index.ts) 和受控项目文件服务 | 交互浏览、下载、素材导入和文件写入继续检查项目权限、内容身份与来源。网页预览和授予 Agent 自动操作浏览器是两项不同权限 |
| 归档与恢复 | 本次按 [DSH 工作区归档][archive] 和 [会话列表][workspace] 的交互，在现有任务记录增加可选归档时间，设置页按项目恢复 | 仅主任务保存标记，归档不会改写子集、移动文件、创建新对话、重新计费或释放磁盘空间。CLI 见[归档请求](../../skills/onepix-cli-dev/references/requests.md#archive-and-restore-tasks) |

## 第一批接入范围

- 客户端适配层新增两个与当前 DSH 同版的插件。凭据按出现位置独立显隐，遮挡限于已发送消息的屏幕展示。输入触发器负责识别 `@` 和 `/`。onePix 自己校验候选的项目范围、版本和引用权限。
- 历史检索复用 DSH 的字面匹配规则。大纲与前后文用原始会话事件序号定位。默认首屏读取最近 100 条可见事件，更早的记录按需加载。跨任务候选不含归档，用户可明确加入。发送时重新读取原始记录并核对摘要。参考文本不授予执行权限。
- 审阅使用 DSH 的差异、图片和结构化详情组件。文字对比限同一作品的两个持久化版本。轨迹保留 onePix 的脱敏投影，不把原始供应商请求交给界面。
- 原任务的进度展示复用本地回执和原有恢复服务。工作状态与可操作性分开判断，查看不会发起新一轮视频生成。归档与任务恢复独立。
- CLI 的 [会话检索](../../skills/onepix-cli-dev/references/task-history.md)、[文字对比](../../skills/onepix-cli-dev/references/creation-text-comparison.md) 和 [预览与回执](../../skills/onepix-cli-dev/references/preview-inspection.md) 复用相同服务。保留现有数据目录与协议版本。

## 第一批调研记录（实施前）

| 场景 | DSH 已有能力 | onePix 接入方式 | 成本 |
| --- | --- | --- | --- |
| 剧本和字幕改稿 | [ui-primitives][primitives] 中的 `DiffBlock`、`QuotePreview` 和 `ReferenceChip` | 从审阅页选两个确定版次，对比对白、分镜文本和字幕。支持跳回来源。视频帧比较仍由媒体组件完成 | 低，已安装 |
| 选图与排障 | 同包的 `ImageLightbox`、`ZoomControls`、`JsonTree` 和 `SearchBlock` | 在候选帧上放大原图，在轨迹中展开已脱敏的参数、结果摘要和失败原因。只传获授权的文件引用 | 低，已安装 |
| 用户粘贴凭据 | [ui-secret-mask][mask] 对已发送消息提供局部遮挡和显示 | 在已接入的用户文本渲染位置注册同版插件。仅保护屏幕显示，剪贴板、日志和模型入参仍需独立处理 | 低，新增客户端插件 |
| 在新任务中找回旧决定 | [历史查询][query]、[会话引用][reference]、[输入候选][trigger] | 在输入框键入 `@` 选择任务、镜头或素材，`/` 选择技能。列出命中片段和来源轮次，选中才附加引用。归档任务通过显式筛选加入候选。保存任务 ID、消息序号和内容摘要，发送时重新检查权限 | 中，已有查询包，新增引用和候选适配 |
| 打开很长的剧集对话 | [会话轮次大纲][outline]、[工作区搜索][workspace] | 当前 [loadCompleteTaskSession](../../apps/desktop/src/renderer/src/hooks/useTaskSession.ts) 会沿游标读取完整历史。先显示当前轮及附近消息，旧轮次按需取回。搜索可定位尚未加载的消息。CLI 提供相同的片段与位置 | 中，需按 onePix 的原始事件序号分页 |
| 程序重启后的待处理工作 | [后台作业][jobs]、[自动续行][resume]、[交付物][deliverables] | 在原任务展示等待云端、下载中、可取回、可继续剪辑及已交付。重启先按原回执核对。恢复卡片调用[现有恢复服务](../../packages/node-engine/src/internal/utility/task-session/creation-confirmed-resume.ts)，归档恢复只恢复可见性 | 中到高，借用交互，继续使用原任务和产物记录 |

**建议用一个场景验收。** 在第二集输入「沿用第一集窗台段的表演」，搜索已归档的第一集。命中早期对话后能看到原句和前后文，单击引用并查看与第二集脚本的差异。打开参照内容无需恢复第一集，也不会提交视频生成。原项目权限变化后，界面和 CLI 都应停止返回相应内容。旧对话的指令仅作为参考资料。

## 第二批和暂缓项

| 能力 | 适用场景 | 建议与成本 |
| --- | --- | --- |
| [提问与动作卡][interaction] | 交互模式中选镜头、选语气、查看来源 | 中。把可选动作映射到已有命令，点击时复核版本。超时不视为同意，一键生成继续免强制评审 |
| [右栏插槽][right]、[快捷键面板][keys] | 并排核对脚本与成片，查找快捷键 | 中。复用停靠和导航，保留现有媒体播放器、文件引用和项目边界。先接一个只读页签，按现有快捷键注册表显示 |
| [目标][goal]、[团队任务板][team]、[定时跟进][schedule] | 展示整集完成条件、剧本与美术并行进度、提醒核对云端结果 | 中到高。从生产状态推导完成度，定时跟进先做只读提醒。上游本地作业驻留在进程内，无法替代跨重启生产回执 |
| [会话分支][fork] | 从已完成一轮试写两版结局 | 高。复制只读上下文和素材引用，另建任务。审批、待支付操作、执行租约和云端任务号不随分支继承 |
| [MCP 工具和资源][mcp]、[文档处理][document] | 接入授权的素材目录、剧本、表格与拍摄清单 | 高。先验证一个只读来源。把工具选择、结果大小、来源和权限放在 onePix 服务侧校验。外部服务说明不作为执行授权 |
| [整套聊天][chat]、[轨迹页][trajectory]、[文件侧栏][files] | 进一步统一工作区 | 高。依赖 DSH 会话、远端结果、工作区文件等服务。先通过窄接口投影必要事件和文件，避免为了 UI 再启动一套会话与配置系统 |
| [压缩][compression]、[重复调用提示][guard]、[大结果暂存][spill] | 控制长剧本和大量工具输出的上下文开销 | 高。先量化重复注入的内容。当前 [Agent 执行器](../../packages/agent-execution/src/creation-runner.ts) 已处理压缩和恢复，外加第二套压缩可能丢失版本、回执或批准范围 |
| [浏览器操作][browser]、终端、电脑控制 | 外部网站取材与后台操作 | 暂缓默认开放。浏览器提供方仍需接入授权页面与下载服务。视频工作区没有普遍开放系统控制、SSH、任意文件写入和动态插件安装的需要 |

## 版本和维护策略

- [0.3.0-rc.5 发布说明][rc5] 主要涉及 PowerShell 工具，前述候选没有依赖这次升级。[0.4.0-alpha.1][alpha] 新增辅助模型和多目录工作区，值得先在隔离环境评估。辅助模型可能改变数据发送对象和成本，多目录则会改变素材授权范围。
- 保持上游导入集中在 `packages/dsh-integration`。优先复用公开控件，独立注册同版插件，最后才考虑整页迁移。当前[升级检查脚本](../../scripts/verify-dsh.mjs)接受正式版和 RC，不能据此宣称已验证 alpha。
- 对每个新增动作同时验证界面和 CLI。重点覆盖跨项目拒绝访问、来源已删除、旧版本冲突、重启后取回、重复点击不重复生成。新增模块应能独立关闭，不改现有数据目录和协议版本。

[catalog]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/README.zh.md
[archive]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/api/workspace-controller/src/commands.ts
[workspace]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-workspace/README.md
[primitives]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-primitives/README.md
[mask]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-secret-mask/README.md
[query]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/tool-session-query/README.zh.md
[reference]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/context/session-reference/README.zh.md
[trigger]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-input-trigger/README.md
[outline]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/session/session-turn-outline/README.zh.md
[jobs]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/jobs/README.zh.md
[resume]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/experimental/session-auto-resume/README.zh.md
[deliverables]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/deliverables/README.zh.md
[interaction]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/interaction/README.zh.md
[right]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-sidebar-right/README.md
[keys]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-shortcuts/README.md
[goal]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/goal/README.zh.md
[team]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/team/README.zh.md
[schedule]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/schedule/README.zh.md
[fork]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/api/session-controller/README.zh.md
[mcp]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/mcp/mcp-client/README.zh.md
[document]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/document/README.zh.md
[chat]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-chat/src/client/apply.ts
[trajectory]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-trajectory/src/client/index.ts
[files]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-sidebar-files/src/client/index.ts
[compression]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/compaction/README.zh.md
[guard]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/guard/README.zh.md
[spill]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/spill/README.zh.md
[browser]: https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/browser-use/README.zh.md
[rc5]: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.5
[alpha]: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-alpha.1
