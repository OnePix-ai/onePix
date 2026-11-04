# 精确短剧对白：P0 与实施验证

日期：2026-11-04。开发记录，不是 Candidate、可信发布或真实口型效果验收。

## 当前状态

用户已批准实施固定 Skill/内嵌短剧流程与第三方 API 方案，并确认没有其他已开通的 provider。已 fetch origin/main，主干仍为 `ae743a38`，没有新主干源码需要合并；复用当前隔离工作树。

已有验证环境的非敏感配置仅有启用的阿里 Token Plan，包含规划、图像、TTS 与 Wan3/HappyHorse 普通视频。保留配置只证明该环境曾配置相应模型，不代表所有阿里云服务都已开通；用户确认没有其他 provider。不打印配置全文、不读取明文密钥、不运行旧继续生成脚本。

本轮生成/上传调用为 **0**。尚无可调用的精确双角色/动物驱动账号，P0 效果项未通过；不以普通配音叙事、模型宣传或协议测试替代。根据批准的 P0 闸门，未开始大规模多角色合同/字幕消费者改造；独立的 direct-video 付费结果恢复缺陷已先行修复，验证结果见下文。

## 当前 provider 的范围

[阿里 Wan3 官方 API](https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference)公开多份参考音频，但没有逐角色音轨到画面目标的绑定合同。参考音频合计不超过 15 秒，且不能与首尾帧路线直接组合；两名角色各 8–10 秒的整镜轨道会超过该合计长度。参考生成不能据此被登记为保留原规范音轨、停顿和目标的精确驱动。

同一文档的音频输入仅列公网/供应商临时 URL；现有 adapter 可构造音频 data URI，不等于接口支持已经确认。未为验证假设而发付费生成，也不以删除准入规则解决。

阿里另有 [wan2.2-s2v 数字人 API](https://help.aliyun.com/zh/model-studio/wan-s2v-api)，采用单图、单音轨，面向真人和卡通人物，需相应地域的百炼服务和 Key。它不是当前 Token Plan 已配置权限的证明，也没有双角色独立驱动及猫狗保证，不能直接承担全部首轮目标。

## 可接入的真实 API 选择

以下均为公开文档证据，未注册账号、上传、连接测试或生成；价格为本次查阅值，不含已有 TTS/图像、其他服务和重试费用，正式调用前复核账号权限及计费。

| 选择 | 实际接口和用途 | 公开参考价格 | 关键限制 |
| --- | --- | --- | --- |
| **优先：WaveSpeed LongCat Avatar 1.5 Multi** | image + left_audio + right_audio，`order=meanwhile` 可作为同长逐角色静音轨的接线候选；异步 job 查询、供应商自有上传 | 480p $0.04/秒，720p $0.08/秒；向整秒计费，最低 3 秒；meanwhile 按两轨最长时长 | 最长 64 秒、超长自动裁剪，故宿主必须提前拒绝超长输入；FPS 和动物效果需真实验证。[官方 API](https://wavespeed.ai/docs/docs-api/wavespeed-ai/longcat-avatar-1.5-multi) |
| **同账号备用：WaveSpeed InfiniteTalk Multi** | 同样提供左右双音轨、同时/顺序模式，适合备用探针 | 480p $0.03/秒，720p $0.06/秒；最低 3 秒 | 官方 Multi 页按两人描述，不能据此宣布猫狗通过；不套用其他模型的具体计费/帧率规则。[官方 API](https://wavespeed.ai/docs/docs-api/wavespeed-ai/infinitetalk-multi) |
| **备用：fal MultiTalk** | image_url + first_audio_url + second_audio_url，支持 data URI/平台上传与异步队列 | 480p $0.20/秒，720p 双倍 | Person 1/2 目标归属需实测；文案帧数范围与 OpenAPI 不一致，不能先承诺 8–10 秒。[模型页](https://fal.ai/models/fal-ai/ai-avatar/multi)、[API](https://fal.ai/models/fal-ai/ai-avatar/multi/api) |
| **仅真人定向修复：Sync** | 已有视频中指定目标坐标或逐帧 bbox，再按音轨对口型 | lipsync-2 在 25fps 下 $0.04–0.05/秒；其他型号另价 | 官方明确不支持动物和非类人主体；lipsync-2/2-pro 需要原片已有自然说话动作，不能按该报价承诺静止嘴部驱动；sync-3 的能力/价格须另核。[目标选择](https://sync.so/docs/developer-guides/speaker-selection)、[模型限制与价格](https://sync.so/docs/models/lipsync) |

推荐先增加 **一个 WaveSpeed provider**，不同时开多个账号。10 秒、720p、两条同长轨且 order=meanwhile 的 LongCat 公布价约 $0.80/次，仅用于估计该视频调用；不是三类效果保证或新增费用授权。

[LongCat 官方模型卡](https://huggingface.co/meituan-longcat/LongCat-Video-Avatar-1.5)声明多流音频、动画和动物泛化；WaveSpeed 托管 Multi API 仍按左右“两个人”描述。因此它是优先探针候选，不能把底层模型声明直接升级为托管服务猫狗验收。

WaveSpeed 有[自有上传 API](https://wavespeed.ai/docs/upload-files-api)，可避免另建公共对象存储；需要最小 adapter、现有设置模板及受控上传/输出恢复接线，不能现在就把任意自定义 URL 配置当成已支持。新增服务需用户自行注册、获取其凭据和可用额度；onePix 接入后仍在原 provider 设置保存，不在聊天中接收密钥。

## 实施闸门与后续

1. 已有 provider 可继续原配音叙事，不能宣称完整精确路线已满足。
2. 新服务账号/凭据就绪后，先按原预算验证上传、可用模型、时长与真实双轨目标；采用原调用核算，不发送阿里密钥给新服务。
3. P0 真实探针验证人类、卡通猫狗、写实猫狗及静音/交接后，才放行对应多角色驱动、字幕及产物消费者改造和正式成片。未达标保持未通过，不降低门槛或增加工作流平台。
4. 在此前继续完成独立的持久交接修复；不把这一修复算作精确对白功能完成。

## 已交付的独立恢复修复

代码提交：`05c9401f`，位于当前 `codex/video-flow-coverage` 开发分支。本轮精确对白整体尚未通过 P0，因此未将该整体能力标记完成或提前集成主干。

- 原生核算 owner 在现有任务绑定 JSON 内保留原请求、调用、配置及完成媒体的交接；上层结果与结算落盘后再精确清理。普通 standalone 保留原生命周期，不冒用创作核算身份。
- 原请求摘要和精确产物 ID 防止跨调用、相同字节不同媒体 ID 的混用；外层 lease 选举与快照存在性检查分开，保留未清理原凭据所需快照。
- 真实 UTF8 JSON 字节与解析节点容量在提交前原子预留，阻止并发争用最后容量后丢失已付费 job；这是原存储的容量事务，不是新核算池。
- 队列保持入队者异步上下文，避免继承前一个调用的 owner。确定未发送时的取消/超时释放预留；已实际收到的远端 job ID 在迟到取消/超时下仍保留。没有返回 job ID 的不确定提交继续为 UNKNOWN，不允许重发。
- 接线覆盖当前共享异步适配器和原 native 视频核算/恢复。UNKNOWN 图片没有既有原生恢复授权，仍保留证据并拒绝重发；本次不宣称所有媒体未知调用都能自动恢复。

## 最终开发验证记录

- direct-media binding 基线：17 项通过。原 `pnpm exec` 的依赖预检尝试安装并在测试开始前失败；使用 `pnpm --config.verify-deps-before-run=false exec vitest` 或本地 Vitest 入口运行，不重装依赖。预检失败不计为测试失败或通过。
- 原恢复缺陷、相同字节不同产物 ID、原调用归属、外层重开、队列上下文、取消/超时和快照保留的回归均有实际 RED→GREEN。真实文件存储的最后容量并发回归在实现时加入并通过，未捕获旧实现的 RED，未将它冒称为已完成 RED 周期。
- 最终源码经控制者重新运行：15 个直接受影响测试套件、**445/445 通过**；命令为 `pnpm --config.verify-deps-before-run=false exec vitest run` 加原报告内列出的 15 个 suite。覆盖原生 accounting、真实 FS 持久化、共享 async runtime、semaphore 及实际四类 SDK adapter 的受控协议正反例；耗时 47.38 秒仅为开发观察。
- `pnpm --config.verify-deps-before-run=false exec tsc -p tsconfig.json --noEmit --pretty false` 退出 0，无诊断；`pnpm --config.verify-deps-before-run=false --filter @onepix/desktop build` 通过，19 个 JavaScript 产物检查通过。构建有既有静态/动态 import 共存提示，未发生构建失败；未改打包策略。
- 三轮独立复审的重要问题已关闭。源码最后改动后另有 3 suite/99 项直接回归和 strict TS 通过，随后控制者再跑上述 445 项最终集合；这些分组重叠，不累加为唯一用例数。
- 未运行真实精确生成，因为缺少上述可调用账号/接口前置条件。未运行无关全仓测试、打包安装、全量 E2E、Release Hardening 或发布门禁；本轮为 provider/持久化恢复改动，直接回归、类型检查及开发构建覆盖其风险，不能作为发布证据。
- 精确驱动合同、同镜多句/字幕 consumer、新 Skill 方法、WaveSpeed 设置模板和 adapter **尚未交付**。待可调用 API 前置条件解决后继续；当前代码提交只交付上述恢复修复。
