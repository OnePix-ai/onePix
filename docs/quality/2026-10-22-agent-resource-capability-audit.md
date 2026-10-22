# Agent 资源能力核实与本轮界面优化

本轮沿用资产入口、任务创建及既有执行流程，修正命名、筛选、引用弹层、版本号显示和规划模型能力识别。资源能力核实依据正式装配、实际命令及存储实现，不以设计文档中的目标能力代替已实现能力。

## 界面与默认行为

- 原“素材”一级入口和中间标题改为“资产”，二级分类为“素材”“样式”。范围筛选复用记忆等资源页面的控件样式，仍保留全局/具体项目文件空间语义。
- 样式搜索、来源、资源状态、资产类型和刷新平铺显示；足够宽时一行排列，窄栏换行，不再折叠“更多筛选”。
- “引用其他项目素材”放在“允许保存全局资产”后，使用与技能/样式共享的弹层复选框；关闭或按 Escape 返回入口，保留最多八个项目的显式授权、失效选择可移除、锁定时关闭等约束。
- 推荐“规划后执行”：确认一次整体方案后执行，兼顾可控性和短交互。新建任务原本已默认 `plan_review`，本轮明确标注“推荐”；既有任务保留所选模式，直接生成和交互式阶段评审仍可用。
- 知识、技能、样式选择名称后的数字是内容版本号，不是数量、费用或评分。任务中的选项和标签不再显示数字，提交仍保存完整 ID、版本和摘要，详情/版本历史仍可追溯。

## 规划模型故障

本机配置的 `deepseek-v4.1-flash-1017` 被发现目录记为普通文本输出，缺少 JSON 能力，因此全局设置可以选中，而任务规划严格校验后判为不可用。[阿里云 DeepSeek 官方文档](https://help.aliyun.com/zh/model-studio/deepseek-api) 列明该准确型号支持 JSON Object；本地 Token Plan 编码器实际使用 `response_format: {type: "json_object"}`，不依赖 JSON Schema。

修正限定该准确型号的权威能力元数据，复用于发现目录和已有目录加载，不改变配置的默认选择、认证或端点，不将未知型号或 `auto` 推断为 JSON 模型。规划默认候选及宿主保存校验与规划能力要求对齐，普通执行文本模型仍可按文本能力使用。

## 当前可确认的能力

“能被发现”“本次被自动使用”“能够写回”是三个不同条件。资源出现在设置区，不代表每个任务都自动读取全部正文。

| 类别 | 发现及引用 | 已有写回操作与限制 |
| --- | --- | --- |
| 素材 | Agent 可主动检索 `assets.query`，采用授权资产的精确版本并复制进当前任务。目录没有每轮自动注入。 | 已有注册、导入、导出、采用、晋升、归档、重新绑定。发布版本不可原位改写；没有统一改名、编辑、删除、恢复命令，归档保留历史。 |
| 样式 | 初始目录包含样式；显式选择、已有绑定或创作默认会被解析，固定依赖版本。 | 支持新建、更新、复制、软删除、恢复、校验和默认设置；内置源需先复制。新增 Logo、参考图、自定义字体缺 Agent 附件写入口。 |
| 知识 | 初始目录及读取/搜索/章节工具可用；规划路径还会按任务目标检索知识。正文按有界页面读取。 | 集合增改删、既有文档元数据和已有附件引用维护、复制、软删除可用。仅凭聊天生成或改写全新知识正文尚未闭环，因为正文需要受控附件，Agent 缺附件创建/导入工具。 |
| 技能 | 初始目录可见，显式/绑定/默认技能正文可进入上下文；读取技能不自动授予执行权限。 | 顶层 Markdown、manifest、examples 可新建/修改/复制/软删除/恢复，新候选需通过验证；附属文件新增同样缺附件写入口。 |
| 记忆 | 可通过资源命令主动列出。初始目录没有 memory；自动注入仅已有绑定或创作默认，没有自动搜集全部相关记忆的通路。 | inline 内容支持新建、修改、复制、合并、软删除、恢复。保存不等于立即生效：稳定偏好需原始用户证据或人类直接发布；推断内容保持候选。 |

四类资源（样式、知识、技能、记忆）的公共读写命令正式装配于 [assembly.ts](../../packages/node-engine/src/internal/utility/assembly.ts)，工具注册见 [resource-toolkit.ts](../../packages/library-management/src/resource-toolkit.ts)。初始目录见 [creation-resource-discovery.ts](../../packages/node-engine/src/internal/utility/resources/creation-resource-discovery.ts)，默认与绑定解析见 [creation-resources.ts](../../packages/node-engine/src/internal/utility/task-session/creation-resources.ts) 和 [resource-selection.ts](../../packages/library-management/src/resource-selection.ts)。

知识正文约束见 [knowledge-owner.ts](../../packages/library-management/src/knowledge-owner.ts)，记忆证据见 [memory-evidence.ts](../../packages/node-engine/src/internal/utility/resources/memory-evidence.ts)。素材操作枚举见 [workspace.ts](../../packages/agent-contracts/src/workspace.ts)，发布与归档语义见 [command-flows.ts](../../packages/node-engine/src/internal/utility/assets/command-flows.ts) 和 [lifecycle-service.ts](../../packages/application/src/assets/lifecycle-service.ts)。

## 用户意图、范围和存储

当前资源写操作已进入宿主授权链：新任务预授权四类资源变更，宿主校验原始动作/命令/授权、范围、最新任务意图、版本和幂等身份，通常不增加逐次强制确认。通用“确实要求保存/修改”的语义理解主要依赖 Agent，尚无覆盖所有资源的独立语义验证器；记忆另有更严格的原始证据规则。因此不能承诺任意自然语言保存表达都能正确完成所有资源的增拷改删。

资源通过共享 owner/store 按全局/当前项目范围保存 JSON 不可变版本及提交记录。项目默认优先，无项目槽才回退全局；显式空默认会抑制自动选择。四类资源的全局权限与素材的全局发布开关有不同宿主约束，不能将该开关概括为所有资源写入全局的总开关。跨项目素材读取另需显式选择；软删除/归档不物理清空用户源文件。

## 仍需补齐的建设

1. 增加受控附件写入及知识正文创作入口，让聊天生成的知识、技能附属文件和样式参考附件可以通过同一 owner 校验后持久化。
2. 补齐相关记忆的自动发现，以及素材目录的有界自动发现/引用策略，避免将“工具可用”误认为“必然自动使用”。
3. 定义素材的新版本编辑、复制、改名、软删除与恢复操作，并统一用户意图、作用范围、版本冲突、回执和失败恢复语义。

上述是本次核实出的能力缺口，本轮界面优化没有将它们记为已实现，也没有绕过原有确定性媒体内核或写入授权。

## 验证与本机交付

应用提交 `33b0321763f569a9bd30d09ebf40fbf394973a84` 已合并推送到主干。最终直接回归：界面 9 个文件 134 项、模型 8 个文件 148 项、资源通路 5 个文件 66 项均通过；正式根 `pnpm typecheck`、`pnpm build`、`git diff --check` 通过。独立 review 未发现可操作的 P1/P2 问题。初次类型检查发现的新项目夹具缺字段、模型测试夹具缺参数和响应字段已补齐，失败运行未计为通过。

实际配置的只读检查确认：`deepseek-v4.1-flash-1017` 从存储中的 `text` 被当前加载目录解释为 `text/json`，默认选择、配置版本和原文件保持不变。没有读取或输出凭据，也没有模型调用。

浅色构建和覆盖后的深色安装版均完成真实 Electron 检查：1440、1280、900、390 窗口宽度没有横向溢出；1280 及以上四个筛选控件同排，390 自动换行；范围控件高 38px、圆角 6px，与其他资源筛选一致。确认跨项目复选框仅在弹层中出现、入口顺序正确、关闭后选择保留，以及推荐默认模式和技能标签无版本数字。截图人工检查通过，自有检查实例正常退出，Renderer 错误为 0。

产物为 `release/local-33b03217/onePix-0.1.0-rc.1-local-33b03217-x64.dmg`。镜像校验及 `node scripts/verify-package.mjs --smoke release/local-33b03217` 通过。旧进程收到正常终止请求后，安装脚本再次检查无运行进程，将旧应用备份到 `release/installed-backup-before-33b03217/onePix.app`，从只读 DMG 覆盖 `/Applications/onePix.app`，逐一核对 635 个文件/链接条目。用户源文件、媒体与配置未由安装器改写，版本仍为 `0.1.0-rc.1`。

- DMG SHA-256：`ea5ec86ecc1d5f4e1d8e49dd2090ffe13bad51727200ae73738f31fd04646bf8`。
- 安装后 `app.asar` SHA-256：`8bd01e159addd6a3281342762cda6820d9119f989e4ca3e8c99fe666e61ad3e1`。
- 安装回执及严格启动探针：`release/local-33b03217/installation-receipt.json`、`installed-startup-probe.json`。
- 深色实际安装版截图/测量：`test-results/asset-task-optimization-installed-33b03217/`；浅色构建截图：`test-results/asset-task-optimization-dev/`。

首个安装位置启动探针未在时限内取得唯一可信 Renderer 目标，未记为通过；结束其他自有检查实例后，使用物理临时 HOME 串行复验，保留原有全部严格断言，确认闭合 Preload、31 个精确模板、Utility 健康及 Node 隔离通过。隔离截图中的规划不可用来自空 Provider 配置，不作为真实配置模型验证；真实配置另由上述只读检查和模型链路回归覆盖。

本次未运行全仓测试、完整 E2E、付费生成、Release Hardening、性能、稳定性或供应链发布证据门禁：范围为局部界面优化、模型目录修复、只读资源能力核实及延续的本地安装验证。产物为未签名/公证的本地开发包，验收不代表可信发布证据。
