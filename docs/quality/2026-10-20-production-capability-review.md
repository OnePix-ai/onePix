# onePix 资产、单集与多集能力复审

此文记录当前实施的可调用边界及证据，不是 Candidate 或可信发布证据。JSON 工作/任务产物、原生准入、发布/采用回执和原 Provider 账本分别承担事实责任。

## 判定方式

- **开发验证**：合同、真实注册入口、原生 owner 与直接回归。不能以只有字段或工具描述记为可执行。
- **受控原生媒体验证**：Controller/Pipeline/文件空间/解码/DSP/浏览器渲染实际执行，模型输出及标明的验收/修复授权端口为受控夹具。
- **真实效果验收**：正常授权的真实模型请求、原始费用/回执，以及真实用户绑定确切成片的完整播放记录。此次没有这项通过证据；系统仍会据此阻止宣称真实多集路线已通过。

固定验证场景为两名虚构成年人、同一窗边桌子、三个镜头；人物正/左/背视图，物品配方另验杯子正/左/顶。支持 1–12 集，三集受控媒体执行串行。Provider 原声不会叠加到规范对白音轨。

## 能力矩阵

各行测试为实现/回归定位；具体命令、RED→GREEN 和结果保存在实施执行记录。所有依赖模型视觉/口型效果的行均仍需真实效果验收。

| ID | 能力 | 开发/原生证据入口 | 状态及边界 |
| --- | --- | --- | --- |
| A1 | 文件、调研与原稿来源 | [screenplay-extraction.test.ts](../../apps/desktop/test/utility/screenplay-extraction.test.ts) | 原生 PDF/DOCX 提取及位置映射已验证；调研仍使用原 Agent 授权。 |
| A2 | 人物正/左/背视图 | [asset-preparation-host.test.ts](../../apps/desktop/test/utility/asset-preparation-host.test.ts) | 同一通用资产配方；真实模型身份一致性待验。 |
| A3 | 场景资产 | [production-references.test.ts](../../packages/application/test/production-references.test.ts) | 场景定义、布局和实际参考槽位分别保留；视觉效果待验。 |
| A4 | 正式分镜 | [drama-storyboard-production.test.ts](../../apps/desktop/test/utility/drama-storyboard-production.test.ts) | 实际图像字节、实例绑定和场景参考进入请求；无占位分镜冒充。 |
| A5 | 调用前完整能力检查 | [production-capability-plan.test.ts](../../packages/application/test/production-capability-plan.test.ts) | 角色类型、参考数量/字节、时长档位和 driving 路线先检查。 |
| A6 | 多人轮流对白 | [dialogue-production.test.ts](../../apps/desktop/test/utility/dialogue-production.test.ts) | 逐句规范文本及独立声音；第一阶段每镜一个可见说话人。 |
| A7 | 实测统一时钟 | [dialogue-clock.test.ts](../../packages/application/test/dialogue-clock.test.ts) | 实测 PCM 样本及有理数 fps；不裁规范台词。 |
| A8 | 正式视频与口型 | [drama-video-production.test.ts](../../apps/desktop/test/utility/drama-video-production.test.ts) | 原生/后处理完整生成路线；Provider 声音不混入规范音轨。 |
| A9 | 真实人工成片验收 | [series-human-assessment.test.ts](../../apps/desktop/test/utility/series-human-assessment.test.ts) | 仅原生真实用户记录可通过；本次没有真实模型样片人工通过。 |
| A10 | 局部字幕及声音修改 | [production-call-reuse.test.ts](../../apps/desktop/test/utility/production-call-reuse.test.ts) | 字幕与声音局部修订均通过受控原生媒体闭环；声音仅增量 1 语音 + 1 视频，未变资产/声音/镜头复用。 |
| A11 | 三种创作策略 | [series-stage-reviews.test.ts](../../apps/desktop/test/utility/series-stage-reviews.test.ts) | 直接/批准连续执行；交互按原策略转发精确子审阅。 |
| A12 | 额度、恢复与取消 | [creation-allowance-ledger.test.ts](../../packages/persistence/test/creation-allowance-ledger.test.ts) | 同一原账本；未知不自动重交；默认无原付费授权则 0 轮。 |
| A13 | 独立物品三视图 | [asset-preparation-host.test.ts](../../apps/desktop/test/utility/asset-preparation-host.test.ts) | 杯子正/左/顶复用同一资产服务，无隐含声音或人脸要求。 |
| A14 | 资产与实例分离 | [production-assets.test.ts](../../packages/domain/test/production-assets.test.ts) | 同款不同实例保留独立状态和引用。 |
| A15 | 独立资产工作 | [creation-work-kinds.test.ts](../../packages/application/test/creation-work-kinds.test.ts) | 资产完成无需假剧本、视频或时间线。 |
| A16 | 用户原图与 ROI | [workspace-asset-sources.test.ts](../../apps/desktop/test/utility/workspace-asset-sources.test.ts) | 有界原图采用、裁切/方向证据；不自动猜测多主体归属。 |
| A17 | 状态、视图和参考优先级 | [production-snapshot.test.ts](../../packages/application/test/production-snapshot.test.ts) | 冻结精确输入及锁定，状态与画面观察分开。 |
| A18 | 生成素材分析 | [production-analysis-source.test.ts](../../apps/desktop/test/utility/production-analysis-source.test.ts) | 来源、实际选定和分析授权分别校验；未知不升级人工通过。 |
| A19 | 驱动音频对齐 | [dialogue-driving-audio.test.ts](../../packages/media/test/dialogue-driving-audio.test.ts) | 前导/尾部静音及非整帧语音样本；正式音轨只保留一份。 |
| A20 | 迟到结果与当前性 | [production-assessment.test.ts](../../packages/application/test/production-assessment.test.ts) | 原结果留档；当前选择、快照和人工结果受精确摘要约束。 |
| A21 | 样式真实消费与素材分类 | [production-style-owner.test.ts](../../apps/desktop/test/utility/production-style-owner.test.ts) | 美术/镜头/排版按消费者执行；样式已归入原素材入口子分类。 |
| R1 | 共同工作合同与视频分支 | [creation-work-v2.test.ts](../../packages/agent-contracts/test/creation-work-v2.test.ts) | V2 判别工作；视频内核消费者显式收窄。 |
| R2 | 来源准备与不重写原稿 | [screenplay-source-map.test.ts](../../packages/application/test/screenplay-source-map.test.ts) | 规范剧本、原稿副本和位置证据；封存原稿不得悄悄重写。 |
| R3 | 镜头前后状态 | [production-snapshot.test.ts](../../packages/application/test/production-snapshot.test.ts) | 实例、持物、轴线和状态闭合。 |
| R4 | 分析与修复目标 | [production-repair-budget.test.ts](../../packages/application/test/production-repair-budget.test.ts) | 类型化目标和原修复限额；不把感知不确定当确定失败。 |
| R5 | 声音驱动时钟 | [dialogue-driving-audio.test.ts](../../packages/media/test/dialogue-driving-audio.test.ts) | 实际测量和已审阅时长冲突会拒绝。 |
| R6 | 样式适用性 | [production-style.test.ts](../../packages/application/test/production-style.test.ts) | 技术视角和资产锁定优先，未适用参数给出机制/原因。 |
| R7 | CAS 与评估当前性 | [production-assessment.test.ts](../../packages/application/test/production-assessment.test.ts) | 旧结果可看，不能覆盖当前选定或复用过期通过。 |
| M1 | 稳定剧集/分集身份 | [series-story-state.test.ts](../../packages/application/test/series-story-state.test.ts) | 标题、显示集号与稳定身份分离。 |
| M2 | Root 与子工作 | [series-creation-flow.test.ts](../../apps/desktop/test/utility/series-creation-flow.test.ts) | 原生派发、原始身份和子任务跳转。 |
| M3 | 规范剧情状态 | [series-story-state.test.ts](../../packages/application/test/series-story-state.test.ts) | 语义状态摘要与提交证明分别保留。 |
| M4 | 实际有限上下文 | [series-context-pack.test.ts](../../packages/application/test/series-context-pack.test.ts) | 真实发送 body 有界，排除未来事实及未选正文。 |
| M5 | 共享资产一次生成 | [series-production-pilot.test.ts](../../apps/desktop/test/utility/series-production-pilot.test.ts) | 受控三集实际 7 张共享图、9 张分镜；每集新采用回执。 |
| M6 | 资产版本复用 | [prepared-asset-publication.test.ts](../../apps/desktop/test/utility/prepared-asset-publication.test.ts) | 全局/项目既有精确版本不重复发布；变化才走新版本。 |
| M7 | 父子独立证明 | [series-child-admission.test.ts](../../packages/application/test/series-child-admission.test.ts) | 子任务不能自签父任务或升级执行范围。 |
| M8 | 持久串行 DAG | [series-coordinator.test.ts](../../packages/application/test/series-coordinator.test.ts) | 媒体串行；故事、媒体、质量依赖分别检查。 |
| M9 | 唯一累计预算 | [creation-allowance-ledger.test.ts](../../packages/persistence/test/creation-allowance-ledger.test.ts) | 调研、文本、图片、语音和视频共用原 Root owner。 |
| M10 | 修复额度不增殖 | [production-revision.test.ts](../../packages/application/test/production-revision.test.ts) | 2 次本地/1 轮原授予付费且最多 3 节点；重启/跨集不重置。 |
| M11 | 恢复与未知 | [series-coordinator.test.ts](../../packages/application/test/series-coordinator.test.ts) | 先保存身份，再派发；只协调原 ID，未知不重交。 |
| M12 | 取消与迟到归档 | [series-coordinator.test.ts](../../packages/application/test/series-coordinator.test.ts) | 先保存取消，后执行；迟到媒体/费用保留，选定不回退。 |
| M13 | 只改一集 | [series-impact.test.ts](../../packages/application/test/series-impact.test.ts) | 字幕走原合成；声音走原生精确复用和原额度；Root 旧交付保持可追溯。 |
| M14 | 真实消费依赖传播 | [series-impact.test.ts](../../packages/application/test/series-impact.test.ts) | 仅失效实际读到变化的 body/视图/声音/状态；影响计算不授予执行权。 |
| M15 | 旧人工结果过期 | [series-human-assessment.test.ts](../../apps/desktop/test/utility/series-human-assessment.test.ts) | 工作或输出变化后旧记录留档、当前性为 false。 |
| M16 | 只生产指定 E2 | [series-coordinator.test.ts](../../packages/application/test/series-coordinator.test.ts) | 不展开未请求集数；必要前置状态只能准备并显式记录。 |
| M17 | 原生项目发布 | [series-publication.test.ts](../../apps/desktop/test/utility/series-publication.test.ts) | 每集媒体及 Root 精确清单；失败/unknown 必须是 partial。 |
| M18 | 三种策略与三集验收 | [series-stage-reviews.test.ts](../../apps/desktop/test/utility/series-stage-reviews.test.ts) | 受控原生三集通过；真实模型及真实人工验收仍待完成。 |
| G1 | 有范围的文件与快照 | [workspace-snapshot-admission.test.ts](../../packages/persistence/test/workspace-snapshot-admission.test.ts) | 项目/全局有界读取，JSON 指针不等于读取授权。 |
| G2 | 全局版本到项目采用 | [asset-adoption-owner.test.ts](../../apps/desktop/test/utility/asset-adoption-owner.test.ts) | 两端授权，新副本和采用回执；不扩大写入全局。 |
| G3 | 输出与全局推广分开 | [asset-publication-owner.test.ts](../../apps/desktop/test/utility/asset-publication-owner.test.ts) | 普通生成输出不自动变成可复用全局资产。 |
| G4 | 项目隔离 | [asset-adoption.test.ts](../../packages/application/test/asset-adoption.test.ts) | 同名资源或同目录不能代替精确 scope。 |
| G5 | 历史删除独立 | [asset-retention.test.ts](../../packages/persistence/test/asset-retention.test.ts) | 保留已发布版本及被采用字节；不清理用户原件。 |
| G6 | 项目根重绑定 | [asset-publication-owner.test.ts](../../apps/desktop/test/utility/asset-publication-owner.test.ts) | 核验原根身份/修订；新根不能沿用旧写入证明。 |
| G7 | 发布恢复 | [asset-publication-store.test.ts](../../packages/persistence/test/asset-publication-store.test.ts) | 不可变发布、事务回执和幂等恢复。 |
| G8 | 便携版本包 | [asset-transfer-owner.test.ts](../../apps/desktop/test/utility/asset-transfer-owner.test.ts) | 完整清单/哈希/边界；导入评估仅是导入声明。 |
| G9 | 文件变化 | [workspace-asset-sources.test.ts](../../apps/desktop/test/utility/workspace-asset-sources.test.ts) | 原字节摘要和采用快照核验，不把变化文件当旧来源。 |
| G10 | 大媒体与解码边界 | [asset-media-materialization.test.ts](../../apps/desktop/test/utility/asset-media-materialization.test.ts) | 按媒体/消费者更小上限，受控流式物化和解码。 |
| G11 | 保留责任 | [asset-retention.test.ts](../../packages/persistence/test/asset-retention.test.ts) | 已发布资产独立于生成/发布任务历史保留。 |
| G12 | 有界发现/就绪 | [asset-catalog-owner.test.ts](../../apps/desktop/test/utility/asset-catalog-owner.test.ts) | 分页、范围和可用性投影；不扫描任意磁盘路径。 |
| G13 | 原稿位置 | [screenplay-source-map.test.ts](../../packages/application/test/screenplay-source-map.test.ts) | 原稿到分集/场次/句稳定定位。 |
| G14 | 已有素材接入 | [adopted-asset-sources.test.ts](../../apps/desktop/test/utility/adopted-asset-sources.test.ts) | 显式采用/发布，不触发模型；不同于调用旧运行时。 |

## 素材保存、引用及样式归类

项目/全局文件空间是范围、根身份和读取授权的入口；生成结果发布到 `<scope-root>/onepix-output/<output-owner-task-id>/media/<run-task-id>/`。可复用资产另有独立不可变版本包、完整清单、哈希与采用回执，历史删除不删除它已承诺保留的媒体。跨任务采用产生当前任务的新引用，保留原资产版本和生成来源；不能用跨任务 JSON 指针或“同一个项目”代替准入。

已发布资产适合跨单集/多集复用，原始文件空间适合保留原稿及素材，两者共用文件范围但承担不同责任。采用“全局可发现 + 项目精确快照”，同时支持项目私有版本；不会把全部创作素材自动推广为全局资产。

样式已收拢到原侧栏位置的“素材”入口，页内“素材文件 / 样式”复用原文件树、原生预览和样式编辑/使用流程。它是素材管理分类，仍由专有样式 schema/资源版本 owner 管理；不会把任意 JSON 文件识别为样式，也没有新设置页、第二份存储或权限 owner。样式按实际消费者进入美术、镜头、排版/品牌合成，技术视角和资产锁定优先。

## 修订与复用的实际边界

字幕和本地重合成沿用 `creation.compose`，计入原制作 Root 的累计本地修订历史。声音修订仍走原短剧 Pipeline，原生 owner 从已完成快照推导语音及实际说话镜头；只接受规范剧本不变、仅声音变化的有限范围。未变化的实际模型输入使用原成功回执的精确字节，另留显式复用证明；新付费调用记回已完成的原 Root 账本，不重开 Root、不开第二个预算池。没有原始批准的付费修复授权时在模型调用前拒绝。

局部声音复用首期接通原生 driving 路线。后处理口型的完整首次制作仍可执行，但其局部声音复用当前明确不可用并在预检拒绝；不会先花费再静默扩大重生成范围。未知付费结果保留原调用及费用，禁止自动重提交；后续外部任务观察能力要继续沿原 ID 扩展。

Root 的已发布交付清单固定原选定版本。子工作修订后旧 Root 交付和人工记录可追溯，评估会过期；不会把新子输出悄悄改标成旧 Root 已验收交付。重组/重新发布必须产生新的原生选择与发布证据。

## 仍需补充及真实验收

1. 在用户现有正常模型配置和明确样片额度下完成真实单集，再由真实用户完整播放确认；随后再验真实三集。受控媒体、模型观察或导入声明均不能填补此项。
2. 后处理口型的声音局部复用及未知修订外部任务的主动观察恢复；继续复用原请求/Job ID，不能通过再提交实现恢复。
3. 高级身份/服装/场景/嘴型感知检查及稳定质量标定。当前确定性通过只证明来源、时钟、发布和技术有效性，不证明画面好看或表演自然。
4. 同镜多人同时说话、多嘴、动物/物品讲话、复杂动作与多场景切换，需要单独登记能力和样片，当前不降级冒充支持。
5. 并行媒体制作、倒叙/分支及复杂跨集依赖，需要显式新调度/故事关系合同；首期不隐式展开。
6. 面向全剧修订后的 Root 重组与新版交付选择可继续建设；现阶段通过原分集工作预览/修改，保留原 Root 的精确历史与当前性提示。

## 本轮最终验证和独立 review

2026-10-22 完整受控单集原生媒体闭环通过（585.34 秒）：初次成片解码 276 帧、规范 A/B 对白与驱动静音精确对齐、Provider 原声不进入混音；字幕修订模型调用增量为 0；B 换声后仅 1 次语音和 1 次视频调用，A 音频及前两镜头摘要不变。B 的 160001 个实际 PCM 样本驱动第三镜头变为 119 帧、字幕 101 帧；自定义字幕保持原作者内容。测试真实执行 Controller、文件授权、DSP、阶段屏障、浏览器渲染和最终合成，模型生成及修复授权端口为显式受控，不是正常 SDK 费用或真实画面质量证据。

受控三集原生媒体闭环此前通过（1462.98 秒）：7 张共享图、9 张分镜、6 段对白、9 段视频、3 个独立发布成片，串行执行并各自采用共享版本；其生成和初始单集验收端口同样受控。最终直接回归和独立 review 在收尾阶段记录。遵循最新 AGENTS.md 按实际跨模块风险选择检查，不因局部界面修改运行全 E2E、打包、Release Hardening、性能或供应链门禁。


最终实现检查：严格 TypeScript、桌面开发构建通过；修订账本与操作服务 87/87 通过，包含同会话换声在调用上限 3 次和金额上限 20 下的重复计数回归。完整单元/合同回归正在运行；跨模块变更需要本次扩展，局部素材分类自身不需要全量门禁。独立 review 在完整实现提交上进行，检查结果另行追加。未运行全 E2E、打包、Release Hardening、Agent Creation、性能/稳定性及供应链证据门禁；这些不是此次开发验证的发布声明。
