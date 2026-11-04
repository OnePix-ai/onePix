# WaveSpeed 与精确对白无密钥接入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** 在现有 provider 设置接入 WaveSpeed LongCat 1.5 Multi（主）与 InfiniteTalk Multi（备用），完成无需密钥的协议、设置、双音轨与短剧离线闭环开发；真实效果待用户配置 Key 后验收。

**Architecture:** 扩展原 direct-media provider、短剧 Skill/固定管线和确定性媒体内核。沿用已交付的 `05c9401f` 原调用交接、容量预留、UNKNOWN、取消及快照恢复。只新增实际 API 所需的上传与双轨语义，不创建通用工作流、GPU 宿主或新设置中心。

**Tech Stack:** pnpm、strict TypeScript、Zod、Vitest、既有 native Chromium/FFmpeg。

**Spec:** `docs/superpowers/specs/2026-11-04-precise-dialogue-iteration-design.md`；承接 `docs/superpowers/plans/2026-11-04-precise-dialogue-direct-api.md`。

## Global Constraints

- 用户于 2026-11-05 明确选定 WaveSpeed，并授权先完成所有无 Key 开发/测试。更新原 P0 顺序：官方真实协议决定接口，可先做离线完整接线；真实调用/效果闸门继续保持，不因缺 Key 降级为假验收。
- provider_id=`wavespeed`，adapter=`wavespeed-avatar@1.0.0`。固定模型顺序：`wavespeed-ai/longcat-avatar-1.5/multi`、`wavespeed-ai/infinitetalk/multi`；模型版本采用已核对协议日期 `2026-11-05`。
- 默认 origin=`https://api.wavespeed.ai`，Bearer；无 Key 可保存 disabled profile；复用原凭据、并发、超时、代理、来源设置和控件。
- 左右音轨分别使用类型化 input kind `driving_audio_left`、`driving_audio_right`，并各自只出现一次；不靠数组顺序或名称猜角色。短剧固定 `order=meanwhile`，同长整镜轨中以静音表示轮流说话。
- LongCat 超过 64 秒在提交前拒绝，不让服务自动裁剪；InfiniteTalk 仍取实际 API 与 onePix 120 秒/3600 帧等原上限较小值。图像/音频字节取资源桥、传输、API 最小限制。
- 上传为 `POST /api/v3/media/uploads` JSON 票据 + 按票据 PUT 原字节；动态 storage URL 按官方合同保留，不转发 API Key，拒绝私网/重定向/伪造上传 grant。
- 输出默认只允许已有公开证据的精确 `https://static.wavespeed.ai` 与用户显式配置来源；不开放任意公网输出。未知来源保留原 job/失败原因，不重新生成；完整输出域与实际媒体须 Key 后核实。
- LongCat 为主；备用仅在能力不适用/确定未提交或已确认失败且原范围/预算允许时选择，UNKNOWN 不得自动切备用产生新费用。模型表展示顺序不作为执行策略。
- 现有三模式/一键、锁、原资源和累计额度不变。真实请求/上传为 0，直到 Key 配置；受控协议和合成只作为工程证据，动物和 FPS/嘴型效果待实测。
- TDD、小范围回归；最后代码后再验；不运行无关全仓/打包/发布门禁。

## Review Focus

- 上传票据为动态 HTTPS，不能破坏签名查询串或把 Key 带到 PUT（Task 2）。
- 余额成功不代表推理 scope/模型权限/效果通过（Task 2、3）。
- 两条驱动或角色互换、少轨、混用单轨和双轨必须在付费前拒绝（Task 1、4）。
- 主模型 UNKNOWN 不触发备用；恢复使用原 job/config/请求与任务回执（Task 2、5）。
- 同镜 A/B/A 的字幕、声音、非发言静音及最终冷读必须一起接通，不能只放宽 schema（Task 4、5）。

---

### Task 1: 双轨共享模型合同

**Files:** `packages/model-ports/src/generation/video.ts`、`packages/provider-adapters/src/direct-media/contracts.ts` 与相邻合同测试；必要的 input-role 窄消费者。

**Interfaces:** `VideoGenerationInput` 与 `DirectMediaInputRole` 增加 `driving_audio_left/right`；operation 增加 `wavespeed-avatar`，output policy 增加 `wavespeed-managed`。保持普通单轨合法，拒绝同一角色重复及单轨/双轨混用；具体双轨配对由 WaveSpeed adapter 验证。

- [x] 写新增两轨/重复/跨任务/单双混用失败测试并验证 RED。
- [x] 最小实现原 schema 枚举与约束，更新确切依赖的窄角色映射。
- [x] 跑模型端口和原 direct protocol 直接回归，GREEN 后提交。

### Task 2: WaveSpeed 固定模型与真实协议 adapter

**Files:** 新建 `packages/provider-adapters/src/wavespeed/{catalog,schemas,adapter,registration,upload-submission,index}.ts`；根窄导出；`node/media-http-transport.ts`、必要的 `node/http-transport.ts`/`http/contracts.ts`；新 WaveSpeed/上传协议测试。

**Interfaces:** 导出 `waveSpeedTemplate()`、`waveSpeedModels()`、`createWaveSpeedBindings(profile)`、`createWaveSpeedRegistration(profile,bindings,dependencies)`；adapter 依赖沿 Seedance 的 snapshot/resources/materializer/media/store/clock/concurrency/observe_failure/sleeper 模式。API transport 的签名上传增量必须绑定 authentic `DirectMediaUploadGrant` 及经已鉴权 WaveSpeed 票据解析的短期对象，不能暴露任意原始网络/磁盘访问。

- [x] 先写真实字段 fixtures 与 submit/poll/status/失败/恢复测试 RED；依据 `.superpowers/wavespeed-api-contract-20261105.md`，不凭营销补参数。
- [x] 实现两个固定 endpoint、严格参数及原资源校验，按已认证票据上传 image 与左右 WAV；保留完整路径/查询与必要票据 headers，API Key 只用于 API origin。
- [x] 用既有 `executeAsyncDirectMedia`、本地容量 reservation、原请求摘要和 owner 交接完成异步查询/下载/恢复。没有远程 cancel 合同，停止按真实本地停止规则处理；delete 不算 cancel。
- [x] connection 用只读 `/api/v3/balance`，仅证明鉴权/余额响应；不以此标记推理权限或动物效果。无 Key 不构造网络调用。
- [x] 覆盖票据 URL/头/方法、私网/重定向、超限、角色音轨、结果多个/未知来源、五终态、提交响应丢失及取消边界。
- [x] 跑 adapter/transport 直接回归，独立 review 后提交。

### Task 3: 原设置与 native runtime 接入

**Files:** `catalog/provider-templates.ts`、原 provider 名称本地化；`node-engine/internal/utility/provider/{direct-media-composition,host}.ts`；`resources/resource-policy/download.ts`；治理 source-paths 与相邻 settings/native/resource-policy 测试。

**Interfaces:** 从 Task 2 导入统一 WaveSpeed template/bindings/registration，不复制两份模型元数据；静态模板保留主备顺序，不用 refreshable 单模型机制。输出 `wavespeed-managed` 策略与原 `createMaterializer` 衔接。

- [x] 写无 Key 保存 disabled、两个模型、原设置字段编辑和 native 注册失败测试 RED。
- [x] 新增静态模板、品牌名、native 路由及精确输出来源策略，保留原 UI 和凭据管道。
- [x] 新增源码登记到现有 provider source allowlist；测试未知/private/CDN 仿冒源拒绝。
- [x] 跑设置/host/来源/边界直接回归，review 后提交。

### Task 4: 同镜多句、角色驱动与逐句字幕完整合同

**Files:** 原计划 Task 3 所列 domain/application/model-port/node/media consumer 和直接测试；按上一轮 `.superpowers` 只读 inventory 定位，不能删除单角色限制而遗留首句消费者。

**Interfaces:** 以规范 screenplay 的逐句引用统一 role/instance/delivery；复用 `DialogueClockV2` 与 `PerformanceDrivingAudioReceiptV2`。将两条驱动明确映射到冻结参考图的 left/right 槽位，原文件/角色绑定及快照决定缓存。字幕使用有界逐句 cue；保留普通视频单 caption 的既有能力，短剧只有一份字幕权威。

- [x] 写 A/B/A 同镜、多角色静音轨与逐句字幕 RED，接 input→snapshot→DSP→video request/receipt→caption/layout/compose→final/source/cold-read。
- [x] 同步锁/文字/质量/repair 与共享 series 读消费者；更新版本、旧媒体只读，不维持两套生成运行时。
- [x] 加错角色、错时钟/轨道/目标、缺句、声音长度改变导致后续失效回归。
- [x] 通过受控 native 完整合成及跨消费者直接回归后 review/提交。

### Task 5: Skill、Agent 固定方法和修订/备用策略

**Files:** 原 short-drama Skill/compiled 产物、两套 Agent 固定指令、planning-methods、原短剧 owner/修订/能力目录与其相邻测试。

- [x] 更新真实 schema 和主 SKILL 必要规则，宿主加载固定引用；实际计划保留连续 A/B/A，不能沿用旧强拆镜指令。
- [x] 默认固定 LongCat，原意图未锁模型且预算允许的确定失败才选择 InfiniteTalk；UNKNOWN/取消/禁用/锁定模型不自动新投片。
- [x] 接通逐句声音/措辞及字幕修订的原 owner、锁/revision/原 allowance；输入目标与输出观察合同分开，素材变化使旧质量记录失效。
- [ ] 延期：自动目标纠正与时间区间局部修补。当前 API 尚无经验证的 ROI/区间控制，且无真实输出观察者；保留明确能力缺口，不构造局部保持证据。原有整镜重做只在原方案授权范围内执行。
- [x] 三类×三模式受控工程矩阵、原 voiceover/silent/单人及普通手动入口回归；Key 缺失/服务拒绝是明确状态，不假装效果已过。
- [x] 重编译原 Skill，跑直接回归、review、提交。

### Task 6: 无 Key 交付与待真实验收记录

- [x] 最终受影响检查、strict TS、开发构建；独立 whole-branch review，修复重要项后重验。
- [x] 记录新 provider 原设置可保存、两个模型选择和受控调用全链；真实调用/动物/精度仍为未验证。
- [x] 给出用户配置 Key 的原入口及之后有界 P0 样片步骤。不新增账号/工作流操作，不输出或代填 Key。

## 执行状态

- 已有恢复 checkpoint `05c9401f` 与调研文档 `f454c2b0` 保持，不重做。
- 用户选择已解除“待供应商选择”的阻塞；无 Key 测试继续，真实服务效果仍单列。

## 集成与最终验证状态

- 已合并最新主干 `54c4c3fc`，当前生产代码基线 `9241bcd4`；provider/Ark、原生一致性事实及规划反馈变化已适配。
- 独立生产代码审查的重要项已修复；真实全链工程检查又发现并修复交互粗剪/终审读取与恢复问题。最终源码和测试夹具之后的 strict TypeScript、desktop 开发构建及 19 项 JavaScript 检查通过。
- 当前基线九条完整工程流程和九条零付费预检全部通过，独立审查已核对去重覆盖和原生证据。原单集字幕/声音修订 pilot 也以退出码 0 通过（550.065 秒）；三次测试命令及证据收集器均退出 0，最终交付记录独立审查通过，范围内无未关闭的重要实现或工程验证项。旧基线结果不计入本次完成数。
- 完整受控工程矩阵不等于真实视觉验收；正式 WaveSpeed 能力目前只表征双人输入协议，动物、原生 FPS/尺寸和精确嘴型等待用户配置 Key 后逐类验证。
- 最终记录见 `docs/quality/2026-11-05-wavespeed-keyless-coverage.md`；本轮不运行无关全仓或发布门禁，不制作安装包。
