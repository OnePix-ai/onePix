# onePix 本地安装包适配修正

基于 `bf78d6e2` 在 Intel Mac 生成本地 DMG。磁盘镜像校验通过，但安装前的实际包验证发现主干打包检查尚未覆盖新增制作代码和内置资源，因此先修复再安装。

- `@onepix/application` 的模块不依赖隐式全局初始化，声明 `sideEffects: false`，让 Renderer 使用已有创作辅助函数时能够排除未引用的服务端工作状态定义。实际 App 浏览器 bundle 回归经过原边界检查，不增加例外；界面布局和交互不变。
- Renderer 的本地创作授权回调及变量明确命名为 `creationAuthorization`，与 IPC 的 `creation_authorization` 对应。原请求字段、预算和用户选择不变，继续验证普通任务及批次传递的原始授权。
- Direct Media 精确源清单补上已有的 DashScope/OpenAI Image 制作能力映射；仍拒绝任何未列入的 Provider 源及缺失的必需源。
- 包资源根明确要求已有 `knowledge` 与 `agent-resource-examples.v1.json`，并与仓库文件集/原始字节核对；篡改任一资源会拒绝。
- 新制作 Main/Utility 代码为 4.99/5.34 MB。仅把包内 JS 的完整运行路径和 Python 调用扫描上限单独设为 8 MiB，保留 4 MiB 外部文本限制及原 AST/包总量边界。回归实际扫描超过 4 MiB 的末尾恶意调用，并拒绝超过 8 MiB 的源码，没有跳过大代码块。

测试先复现资源/源清单/代码大小/真实 Renderer 依赖边界失败；修正后 5 个直接回归文件 299/299 通过，包检查定向 17/17 通过，严格类型检查通过。初次 UI 测试缺 SVG 加载器，修复夹具后确认真实边界失败；局部标识符调整误触的调研模块路径也已在构建回归中发现并恢复。上述失败没有记作通过。

此次只执行相关打包和创作入口回归，没有运行完整 E2E、Release Hardening 或可信发布门禁。本地无签名安装包用于当前机器验证，不是已签名/公证发布版本。最终镜像、应用包摘要、完整性/启动检查和安装回执保存在 `release/local-<commit>/` 的本地产物中。

完整实际包检查继续暴露出 Main 已使用的 `resources/template-sources/catalog.ts` 不在源码清单资源子集中；已精确登记该文件并校验原始摘要，拒绝其它未审阅的资源源码。新增正/负用例先失败后通过。该跟进只改变包验证工具及测试，已经生成的应用和 DMG 字节不变。

包内静态检查通过后，真实启动探针发现它仍预期旧 `library`/`renderStyles` 顶层接口，遗漏当前 `taskSession`、`taskResources` 和 `searchConnectors`。用实际 `createOnePixApi` 构造结果替代旧测试夹具，先确认失败，再同步精确闭合清单；未知接口、坏健康状态、Node 全局暴露和真实用户目录隔离断言均保留。该修正只涉及检查工具，不改变实际 Preload API 或应用包。

## 本机安装验证

最终 `local-aea369fd` DMG 校验和有效，完整包检查及原生启动 smoke 通过。从 DMG 只读挂载内容复制并逐文件核对，已替换 `/Applications/onePix.app`；旧应用整体保存在 `release/installed-backup-before-aea369fd/onePix.app`。安装操作没有写入用户项目、媒体或 `~/.onepix`。

直接把 `.app` 根传给包检查 CLI 时，其外层目录格式导致标准 Framework 链接被拒绝；没有将该次失败计为通过。安装内容已与先前完整验证的包逐文件一致，再直接启动安装位置的实际可执行文件，复用原 `waitForRendererHealth`/`validateRendererProbe`，确认闭合 Preload、31 个精确模板、Utility 健康、可信 URL、已挂载工作台及 Node 全局隔离全部通过。测试只用临时用户目录，自有进程与目录在验证后清理。

本机最终安装 archive SHA-256 为 `8c1f71be3429b9d0accbdb660e4ebf8bd9a209f7b132d9fcc9582d4e87fbb75b`。实际探针结果、DMG 摘要、安装回执与旧版位置已保存到 `release/local-aea369fd/`；应用代码构建提交为 `aea369fd`，后续模板清单及 Preload 跟进仅改变校验工具。
