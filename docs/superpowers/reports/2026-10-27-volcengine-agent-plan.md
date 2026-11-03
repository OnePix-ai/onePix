# 火山方舟 Agent Plan 接入交付记录

日期：2026-10-27。

用户补充后，接入目标明确为当前最高档 **Max**。已重新核对官方套餐清单：现有本次三类模型均在 Max 支持范围内，因此保持完整目录和专属接口，无需增加套餐切换参数。用户尚未购买套餐或提供 Key，不代表账号已开通；真实额度和限流由方舟服务端判定。官方未明确给出 Max 固定并发数字，当前可调并发保持不变。

此次补充仅更新接入目标记录，没有修改运行时代码；重新运行 Plan 目录、图片、视频三个测试文件，**43/43 通过**，`git diff --check` 通过。未重复全量类型检查、E2E 或打包：此次为文档澄清，原代码验证结论保持不变。

## 使用方式

在现有设置的供应商列表中新增“火山方舟 Agent Plan”，保存 Agent Plan 专属 API Key 并启用，再选择所需的文本、图片、视频默认模型。固定 Base URL 为 `https://ark.cn-beijing.volces.com/api/plan/v3`，不会回退至普通方舟路径或共享普通方舟凭据。文本规划的 JSON 能力沿用现有显式验证流程；模型出现在目录中不代表该能力已经通过账号实测。

## 已实现

- 独立供应商 `volcengine-agent-plan`，一个实例与 Key 组合三类能力。
- 14 个文本模型/路由项：Seed 2.1 Pro/Lite、Seed 2.0 Mini、Seed Evolving、DeepSeek V4 Flash/Pro、DeepSeek V4.1 Flash/Economy、GLM 5.3/Flash、Kimi K2.8 Preview/K3/K3.1 Pro、ark-code-latest。使用固定白名单，不调用无文档依据的模型列表接口。
- Seedream 5.0 Pro、Flash：文生图、最多 10 张图片参考、PNG/JPEG，结果以 Base64 经既有媒体校验入库。
- Seedance 2.5、2.0、2.0 Fast、2.0 Mini：文生视频、首帧/首尾帧、图片及音频参考、有声视频、联网搜索开关，以及按型号限制的时长和分辨率。
- 创建、轮询、取消与任务绑定/恢复；恢复已提交视频只查询原任务，本地取消恢复等待不删除远端任务，不重新提交。
- 文本常规/流式与结构化输出接入现有端口和 Agent 租约；连接测试使用最多 8 输出 token、30 秒窗口的一次文本请求，不发起图片/视频生成。
- 设置界面显示完整固定地址、专属 Key 要求、视频需要 Large/Max 的提示，以及本地参考视频限制。

## 能力边界

现有资源解析器只提供本地字节，无法提供官方视频参考要求的公网 URL 或素材 ID。因此此次明确拒绝本地参考视频，不提供依赖它的视频编辑/延长入口，也没有新增素材托管服务。2.5 支持当前可传输的最多 30 张图片 + 10 个音频参考；共享视频容器上限为 50，分模型数量、素材归属和字节预算继续独立校验。2.0 系列不能仅使用音频参考。

未接入 Agent Plan 的语音、向量化、远端 Harness、图片图层拆分或多张图片批量输出。官方文档网址保留在本记录及设计中；设置内沿用现有导航权限，没有为帮助链接增加外部浏览 IPC。

## 验证结果

最终代码修改之后执行：

- `node_modules/.bin/vitest run` 指定 19 个受影响文件：**477/477 通过**。范围包括新增四类 Plan 测试、原有 Seedream/Seedance、模板与 LLM 绑定/编解码/SSE、能力证据/探测、共享生成契约、供应商组合/设置/Host 及已提交视频恢复。
- `node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false`：退出 0，无诊断。
- `git diff --check`：退出 0。
- 独立代码复查：连接测试问题已修复并重跑；最终无未解决的 Critical/Important。复查代理独立重跑 45 项聚焦测试全部通过。

未运行全量测试、完整 E2E、打包或 Release Hardening/性能/稳定性/供应链证据门禁：此次改动集中于供应商适配与直接调用方，按仓库验证规则执行受影响测试与回归即可。未进行真实账号/套餐或付费生成实测：用户未提供专属 Key。本次为开发验证，不是 Candidate 或可信发布证据。

工作树依赖最初缺少完整链接；测试复用了本机已有依赖，未修改依赖清单与锁文件。开发阶段改动保留在当前工作树，未修改仓库外旧实现；后续用户已授权合并主干并推送。

## 官方依据

- [Agent Plan 视觉接入](https://ark.volcengine.com/docs/82379/2375486)
- [模型与套餐清单](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-plan-overview#3d801f5f)
- [文本工具接入](https://ark.volcengine.com/region:cn-beijing/docs/agent-plan-personal-other-tools)
- [图片 API](https://ark.volcengine.com/region:cn-beijing/docs/image-generation-api)
- [Seedream 5.0 Pro / Flash](https://ark.volcengine.com/region:cn-beijing/docs/seedream-5-0-pro)
- [视频创建 API](https://ark.volcengine.com/region:cn-beijing/docs/create-video-generation-task-api)

## 合并前验证

用户授权合并主干并推送后，再次运行两项改动的相关测试并集：28 个文件，596/596 通过；TypeScript 检查与暂存差异检查通过。按仓库规则未运行全量 E2E、打包或发布证据门禁。整合提交与远端状态以 Git 记录为准。
