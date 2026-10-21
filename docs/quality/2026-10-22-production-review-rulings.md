# onePix 制作闭环最终验证、review 与决策记录

本记录对应独立工作树分支 `codex/production-loop`，起点 `5a7ff146`。产品源码/原始素材不迁移、不清空。本文只记录开发证据；真实模型与真实用户感知验收尚待完成。

## 独立 review 与修复

一次独立全分支 review：`gpt-6-astra`，只读范围 `5a7ff146..5507a146`。无 Critical，无单独 Minor；5 项 Important 均接受并在同一修复轮次处理，无第二次 review。

| 发现 | 修复与验证 |
| --- | --- |
| Root 与子集外部视频恢复身份混用；批准单集拒绝原 Job 恢复 | `1e88d94f`：原始 Root 账本与子集媒体 Job 分离，原生停止状态恢复；105 项直接测试通过。 |
| 台词修改无法影响真实生成 | `628246a1`：原生 `creation.screenplay.revise`、不可变修订证明、锁定保护、源映射及剧集状态重封存；实际 Controller/媒体单集通过。 |
| 便携包及普通素材能力只有底层服务，缺实际入口 | `628246a1`：`assets.export/import/register` 接现有 Main 文件授权与原生发布服务；真实文件/解码完整命令链通过。 |
| 选定其他项目采用、全局推广入口缺失 | `628246a1`：现有任务控件中的折叠选择、精确只读授权与 `assets.promote`，本次激活意图生效；原生端到端验证通过。 |
| 跨集影响只有纯函数，Agent 无实际查询入口 | `9902e978`：`creation.series.impact`、原生选定交付读取与原累计账本，10 项策略/纯函数及 2 项真实 Creator 入口通过。 |

修复过程中额外发现并补回：Root JSON 交付回写无需视频、禁止泛用提案替换已封存 Root 选择、跨任务元数据在媒体读取前校验、原生台词查询按历史修订回执恢复、通用对话事件保持当前独立 v1 协议、BMP 当前消费合同。均有直接回归。

## 执行结果

原生单集、三集及资产完整命令链均已实际通过；下列是分批执行的检查，存在重复覆盖，计数不能相加。源码运行时修复保存在 `6512c591`、诊断路径独立化保存在 `2bf2de55`，Node 媒体声明修复保存在 `fc9b6110`，公开存储声明修复保存在 `79943311`。

| 检查 | 实际结果 | 作用及界限 |
| --- | --- | --- |
| 单集受控原生媒体闭环 | 1/1，通过 807.19 秒 | 276 帧初始成片；字幕零模型；B 新台词实际进入新语音/视频请求；A 与未变镜头复用。 |
| 三集受控原生媒体闭环 | 1/1，通过 1423.97 秒 | 7 共享图 + 9 分镜 + 6 对白 + 9 视频 + 3 独立发布成片；真实 Root 回写及 E2 字幕影响查询，查询生成增量为零。 |
| 资产原生命令完整链 | 1/1，通过 306.96 秒 | 真文件导出/重新导入、普通素材解码注册、全局推广、所选项目采用及更新意图授权；零模型。 |
| 原始任务恢复直接回归 | 105/105 | 原 Job、子集媒体身份和 Root 累计账本。 |
| 台词修订及自动/自定义字幕 | 63/63 | 原文保留、锁定、原生修订及实际消费者范围。 |
| 追加来源/修订证明及 JSON 终态 | 14/14 | 外部指针在媒体读取前拒绝；历史修订按原回执查询。 |
| 原生 Root 停止恢复/JSON 回写 | 2/2 | 实际 Controller/FsTask/会话；终态媒体验证端口明确受控。 |
| 现有创作/会话/直接媒体 | 135/135 | 聚合 Root 规则调整后的当前视频与普通任务。 |
| 当前素材策略/任务/授权控件 | 109/109 | BMP、缓冲消费上限、音频流式保存、现有任务及来源项目显式勾选。 |
| 已定位失败及分页复核 | 43/43 | 现有 Renderer、命令库存、目录分页和真实直接创作准入；浏览器环境已配置。 |
| 素材/样式入口、导航及 IPC | 7/7 | 原侧栏位置、页内分类、原预览/使用动作和闭合通道。 |
| 原生 I/O 诊断路径 | 1/1 | 开启真实诊断写入，文件属于测试自有临时目录。 |
| 媒体 Node/图像/音频直接回归 | 74/74 | 失败先行修复 strip-only 参数属性，保留实际解码和样本算法。 |
| 构建后 Node/包源正向合同子集 | 11/11 | 已观察到的导入根因复核；不是完整打包或可信发布门禁。 |
| 存储及 CLI 直接回归 | 21/21 | 原始记录只读、资产发布/保留与 CLI 单元合同，不是发布门禁。 |
| 最终桌面开发构建 | 通过 | 最后源码调整后重新执行 `pnpm build`；Main/Utility、Preload 和 Renderer 均成功。 |
| 严格类型、技能编译一致性 | 通过；10 个 manifest | `pnpm typecheck`、`pnpm agent-skills:check`。 |

103 个显式受影响测试文件的首轮运行：100 文件通过，771 个测试通过，12 失败，1 跳过。12 失败分别是当前 v2 单元夹具、命令数量旧断言和缺浏览器环境，均在上表对应直接回归中验证；该首轮不是一次全绿执行。更早中止的全量探索也不计为通过证据，其相关发现已定向复核。

独立 reviewer 所提五项均有失败先行/通过回归；后续构建检查又定位到新公开类的 TypeScript 参数属性不被 Node strip-only 支持，统一改为等价显式字段及赋值，没有变更时钟、算法、账本或文件授权。只重跑受影响单元/CLI、类型和开发构建，没有因等价声明重复昂贵媒体闭环。

可检阅的[过滤日志摘要](evidence/2026-10-22-production/verification.txt)、[选取的失败先行证据](evidence/2026-10-22-production/selected-red-evidence.txt)及[受控原生三集交付 JSON](evidence/2026-10-22-production/controlled-native-series-delivery.json)均在仓库。摘要附原始日志 SHA-256，删除长数据行/本机工作树前缀；不是原始日志的逐字副本。三集 JSON 只记录合成测试事实，不作为可导入资产或真实验收回执。

复现原生媒体用例需先 `pnpm build`，设置绝对路径 `ONEPIX_STANDARD_CHROMIUM_EXECUTABLE` 与 `ONEPIX_STANDARD_RENDER_ASSETS_ROOT`（后者通常为本仓库 `packages/node-engine/dist/render-host`），再分别运行以下用例；它们使用受控生成端口：

```sh
pnpm exec vitest run apps/desktop/test/utility/short-drama-pilot.test.ts
pnpm exec vitest run apps/desktop/test/utility/series-production-pilot.test.ts
pnpm exec vitest run apps/desktop/test/utility/asset-command-flows-entry.test.ts
```

原生测试环境变量缺失时相应用例会明确跳过；本次日志记录的是配置真实浏览器后的实际执行。

## 未执行或仍待完成

- 真实 SDK 画面、表演、身份/服装/场景一致性和真实人工完整播放验收待完成；受控样本不记作真实效果通过。
- 后处理口型的局部声音复用、未知修订 Job 的主动观察恢复、修改后整组新版交付、复杂动作、多嘴/非人类说话和并行媒体调度仍需后续能力；当前预检/当前性规则明确限制，未默默降级。
- 按最新用户 AGENTS.md，未运行 `pnpm verify:task`、全 E2E、完整打包、Release Hardening、Agent Creation、性能/稳定性或供应链证据门禁。本次不是 Candidate 或可信发布验证。

## Rulings I made

以下逐条保留执行账本中的全部决策及错误代价，按资产 → 单集 → 多集的执行顺序排列。涉及历史兼容的早期决策由用户最新未发布升级规则及后续决策取代；历史条目保留便于审计。未逐项请求确认遵循本会话的连续实施授权。

1. `2026-10-20-asset-spaces-implementation:20` — Task 2: Ruling: Asset owner records require new allowlisted agent/native namespaces and owner lease ordering — reuse guarded records instead of a parallel unguarded store — cost if wrong: native persistence integration must be corrected before asset execution is enabled.

2. `2026-10-20-asset-spaces-implementation:25` — Task 3: Ruling: Native code at the approved 5a7ff146 baseline publishes under onepix-output/<output-owner-task-id>/media/<run-task-id>, not the historical 生成结果/<task-id> described by the plan — preserve the existing native protocol and update location documentation/compilers — cost if wrong: asset lookup/transport paths must be corrected; no legacy files are moved or removed.

3. `2026-10-20-asset-spaces-implementation:35` — Task 6: Ruling: Export preserves immutable version bytes and rejects JSON containing private paths, live credentials, expiring preview URLs, or foreign runtime references instead of silently redacting the same version — integrity requires a distinct version for changed content — cost if wrong: an unsafe old package needs a portable derived version before export.

4. `2026-10-20-asset-spaces-implementation:38` — Task 7: Ruling: A bounded resource importer alone leaves asset publication buffering the full payload — add an optional bounded stream method to the existing ArtifactStore and reuse its pending/manifest transaction — cost if wrong: original artifact crash-recovery behavior needs correction; direct artifact regressions are required.

5. `2026-10-20-asset-spaces-implementation:43` — Task 8: Ruling: Rebuilding a discoverable projection must not consume the approved publication selection CAS revision — keep selection revision unchanged for cache-only additions and bind cursors to projection content hashes as well — cost if wrong: concurrent discovery can block completion of an otherwise committed publication; a direct RED→GREEN test covers it.

6. `2026-10-20-short-drama-implementation:25` — Ruling: Version the work-carrying creation document, state, model turn/decision, admission/initialization/intent, planning attempt/binding, journal and work-view contracts as V2, with eight separate active record namespaces. Keep generic task-session transport and independent authorization/media receipts at their own existing versions, carrying the explicitly versioned V2 creation payload. — These generic transports also serve manual/history tasks and do not interpret work internals; mechanically bumping every unrelated receipt would conflate independent protocols. — Cost if wrong: additional explicit transport version changes and frontend client updates; runtime V1 work envelopes are already rejected, while their original files stay read-only.

7. `2026-10-20-short-drama-implementation:29` — Ruling: Keep the generic prompt-style capability descriptor as a description of supported prompt fields; node-specific consumed fields are compiled by production-style rather than altering that generic metadata contract. Extract the shared Digital Human talking-video invocation in T7, when exact driving timing and original receipts are available. — This avoids confusing available mechanisms with a node's consumed inputs and avoids duplicating the video invocation before its consumer exists. — Cost if wrong: T4/T7/T9 must finish the actual prompt/request wiring and preserve the original Digital Human path; these remain required tasks, not completed integration claims.

8. `2026-10-20-short-drama-implementation:32` — Ruling: Asset preparation lifecycle is setup_environment → normalize_sources → prepare_assets → finalize. — The plan references a four-step list in the umbrella, but that list is absent; these four names directly preserve the described preparation phases, with optional original afterCheckpoint review policy rather than mandatory new reviews. — Cost if wrong: stage labels and original checkpoint adapters need a coordinated rename before shipping.

9. `2026-10-20-short-drama-implementation:42` — Ruling: Place shared exact sample/frame arithmetic in domain and re-export it from media/planning; application policies import domain. — Media already depends on application, so the literal plan location as application import would introduce a package cycle. — Cost if wrong: a small shared arithmetic module can move to a dedicated pure contracts package; semantics and evidence stay unchanged.

10. `2026-10-20-short-drama-implementation:48` — Ruling: Own provider selection, adapter identity and production route schemas once in the pure domain contract, retaining application/model-port public re-exports. — T3's application compiler importing model-ports introduced an undeclared reverse dependency; the observed barrel initialization failure exposed it. The temporary narrow application export fixed load order but not package direction, so it is removed in the final implementation. — Cost if wrong: relocating these three pure contracts without changing their runtime schemas; existing provider contracts/adapter tests must remain green.

11. `2026-10-20-short-drama-implementation:52` — Ruling: Compile production references asynchronously to hash every actual input byte, while persisting only exact refs, byte counts/digests and provider slots. — The plan's synchronous signature omitted the browser-safe SHA-256 boundary; trusting caller-declared byte digests would weaken the freeze. — Cost if wrong: callers await one pure deterministic compiler; no new authority or media generation is introduced.

12. `2026-10-20-short-drama-implementation:64` — Ruling: Execute postprocess lip sync only through an adapter-registered production workflow descriptor bound to the exact original workflow digest and typed source-video/driving-audio slots. Keep source-only RunningHub IDs unavailable rather than guessing mappings. — Existing generic Workflow schema/port availability is not evidence of lip-sync semantics; the native characterized route can fulfill the first pilot. — Cost if wrong: a real postprocess sample needs a characterized mapping/config before enablement; controlled software tests can exercise the route meanwhile, and final capability evidence must distinguish this from a ready bundled provider.

13. `2026-10-20-short-drama-implementation:87` — Ruling: Add optional closed local $defs reuse to portable tool metadata, and use it for the complete nine-kind execution descriptor, instead of raising JSON safety bounds or replacing nested runtime contracts with arbitrary JSON. Only root definitions and #/$defs/<bounded-safe-name> references are supported; missing/external/nested/recursive references reject. The validator visits definitions without external resolution or expansion, checks graph depth, and inlines tiny scalar definitions while sharing structures. Default portable conversions remain inline. Reason: the genuinely typed nine-kind descriptor exceeded the existing 8,192-node bound when fully duplicated; plain reused output also exceeded 256 definition keys. Current actual Node/compiler descriptor: 168 definitions, 3,712 nodes, 57,443 bytes, within original limits. Runtime Zod parsing remains strict. Cost if wrong: a provider that cannot read closed local definitions needs a selected-branch inline descriptor at that provider boundary, not a weaker runtime parser or larger untrusted JSON limits. Added explicit security and compiler-CLI regressions.

14. `2026-10-20-short-drama-implementation:103` — Ruling: Retain exact ArtifactRef-to-original-record bindings under production/media-bindings in the existing ArtifactStore, instead of guessing the first record with a matching digest or adding a second asset/runtime store. A cold registry can encounter two distinct owned records with identical bytes. Native producers retain the exact verified original record while their original manifest binding is available; readers can only verify/recover that binding and cannot create it. Both record identity and current actual bytes are checked. Cost if wrong: missing historical bindings with ambiguous duplicate bytes remain unavailable rather than silently selecting another file. Cold read-only recovery and changed-record tests reproduced the original bug and now pass.

15. `2026-10-20-short-drama-implementation:107` — Ruling: Carry the existing shared ProductionPhaseResult and ProductionPlan metadata in the thin short-drama checkpoint alongside retained snapshot/video refs. These are the same phase/approval proofs consumed by the existing kernel; decoded image/audio bytes remain excluded. A ResourceRef-only context could not preserve the shared review/approval barrier and would force a parallel protocol. Cost if wrong: the strict checkpoint parser rejects incomplete phase metadata before video dispatch. prepare_production and produce_assets return named typed result objects; the pinned provider trace follows the existing snapshot-ID suffix contract, separately from the original admission's hash of the full snapshot.

16. `2026-10-20-short-drama-implementation:135` — Ruling: the full native video test performs three actual 1080x1920 FFmpeg clips and repeated readonly verification/probe paths. It passed in isolation at 28.7 seconds but hit the generic 30-second *test* limit when run alongside strict tsc and other media tests. Its case timeout is now 90 seconds, retaining all media assertions and bounded production subprocess deadlines. This is neither a product timeout increase nor performance evidence. The 50 other direct regressions passed in that batch; the timeout was recorded, not reclassified as a passing run. Latest post-presentation strict typecheck/direct regressions are still required before this partial checkpoint is committed. Final verify:task, T9 full entry/quality/assets/UI/Skills, T10, all series tasks and fresh independent review are still outstanding.

17. `2026-10-20-short-drama-implementation:151` — Creation production plans are now retained in the original FilePipelineRunCompositionStore, with original creation phase and parent allowance proof sealed before generation. Storage independently rejects mismatched proof/allowance/checkpoint/plan; the native writer first verifies original authority and session-sealed plan. Completed history can read the same plan after the current phase is replaced, while running history cannot authorize new effects. Actual persistence/native historical tests passed 6/6. Source request/admission equality and work-history checks remain. Ruling: extend the original production record with typed creation_seal rather than treating creation as standalone or introducing a second plan store — creation feedback needs its actual derivation and parent allowance, not the standalone no-feedback restriction — cost if wrong: missing historical proof remains unavailable, never grants a fresh producer call.

18. `2026-10-20-short-drama-implementation:153` — Product method packages asset-preparation/short-drama are now registered in reviewed compiler catalog with exact true pipeline identities, allowed commands and no independent generation permissions. script-to-video now follows original execution_policy; plan_review still requires original approval, direct adds no mandatory stage confirmation. screenplay-writing and video-production-planning now distinguish canonical measured dialogue, exact asset versions, art/camera/layout/brand and original authority. Three observed failing real-loader tests became green; compiler/catalog/loader direct set passed 12/12, agent-skills:check passed with 9 reviewed methods. Compiled changes affect only these 5 reviewed sources and index (2 new executable methods, 3 changed existing bundles), not unrelated golden files. Ruling: existing read-only baseline findings plus real loader/contract regressions are used inline for product Skills, without per-package implementer agents — user selected primary-agent continuous implementation and one final fresh review — cost if wrong: guidance compliance still needs final independent inspection and actual authorized model/human acceptance; compilation is not behavioral model evidence.

19. `2026-10-20-short-drama-implementation:159` — Initial automatic work declaration: CreationController derives a one-time allowed work-kind set only from original agent initialization/capabilities. A pristine provisional video can become asset_preparation before any operation/media/artifact; bindings/styles/identity are preserved and default placeholder history is retired without removing user source/media. Existing manual video and already-bound/started work cannot change type; a proposal cannot add declaration permission. Pure app tests plus all 51 existing session regressions and feedback test passed 54/54. Ruling: automatic empty work is provisional until its first actual content/operation, and native readiness-only style binding does not consume that permission — otherwise cup requests could never reach the generic recipe — cost if wrong: semantic goal classification is still an Agent responsibility; typed current work and original capability scope remain explicit, never report an asset-only result as a video.

20. `2026-10-20-short-drama-implementation:193` — Ruling: streamed adopted image resources must be materialized under the same native task with verified identical bytes before being exposed as image artifacts — real production storage route differs from the controlled port; relabeling JSON references is invalid — cost if wrong: extra bounded local raster copy, not extra generation. Imported logical/source claims still do not establish perceptual or human acceptance.

21. `2026-10-20-short-drama-implementation:202` — Ruling: native published generation evidence establishes reusable logical subject/view identity, not observed visual correctness — imported or caller-labelled evidence must not authorize a subject/ROI or redraw — cost if wrong: some imported assets remain blocked until explicit native assignment, while perception/human status stays not-assessed.

22. `2026-10-20-short-drama-implementation:213` — Ruling: global-save consent is publication-only, separate from general global asset management — the UI label and user intent grant saving, not unrelated archive/rebind operations — cost if wrong: a separately granted general management capability does not implicitly publish, requiring the actual explicit publication choice.

23. `2026-10-20-short-drama-implementation:228` — Ruling: recognize only the exact generated six-way arbitrary-JSON data definition in trusted Zod-to-portable conversion, not arbitrary recursive object contracts — JSON tool data is valid, recursive tool contracts remain forbidden — cost if wrong: an unfamiliar future Zod data representation fails closed rather than silently broadening a schema.

24. `2026-10-20-short-drama-implementation:246` — Ruling: native filesystem view verification test budget is 120s — real closure validation adds independent reads; observed suite max 28.5s is too close to old 30s under concurrent typechecking — risk is longer failure detection, no assertion removed.

25. `2026-10-20-short-drama-implementation:250` — Ruling: while the long native single-episode regressions run, begin the series pure state/contracts work allowed by the umbrella plan — it has no media effects and does not activate series production before genuine single-episode acceptance — risk is interface adjustment after final native gaps are fixed; T9/T10 stay open and are not marked complete.

26. `2026-10-20-short-drama-implementation:265` — Ruling: source-text sealing can use existing authorized workspace write/import of source-map JSON followed by canonical screenplay JSON, then native map validation at adoption — this preserves actual raw source ResourceRefs without adding a second editor or a new source mutation grant — cost if wrong: extra local file operations and an invalid authored map is rejected before media. PDF/DOCX will still require independent original extraction proof, not caller-authored text.

27. `2026-10-20-short-drama-implementation:272` — Ruling: existing original user plan approval of exact source/subject/angle/ROI and finite redraw node constitutes explicit user assignment, avoiding a new UI/confirmation surface. A model's authority:user JSON in an unapproved direct request fails before effects. Already independently verified local library views still support one-click use. Source locator JSON is an address (schema_version/workspace_adoption_id/artifact_digest), never authority; source native owner resolves actual original FileCreationSourceAdoptionStore+verifyCreationSourceAdoption. Cost if wrong: approved-source flow unavailable, not silent model self-approval.

28. `2026-10-20-short-drama-implementation:288` — Ruling: a fresh current production execution may detach completed old phase/stage-review CURRENT pointers while retaining exact old operation, approval/allowance and immutable historical composition seal — otherwise same-work typed edits or execution-only voice changes cannot start without replaying stale phase proofs — cost if wrong: a new explicitly authorized operation enters its own phase; no old operation is reopened or old evidence deleted. Controller/session/phase regression79/79 PASS task-6-next-phase-green.log.

29. `2026-10-20-short-drama-implementation:289` — Ruling: canonical screenplay authority reference stays stable in the work while Snapshot.screenplay retains the newly adopted local input copy — identical byte adoption must not rewrite locked source provenance — cost if wrong: two distinct references with explicit responsibilities, not a second screenplay source of truth. Actual native prepare RED -> GREEN1/1 task-6-canonical-adoption-green.log.

30. `2026-10-20-short-drama-implementation:290` — Ruling: fresh full one-click removes prior production metadata along with prior continuity, keeping retained source/media/history — obsolete producer seals must not change a new original generation into voice repair — cost if wrong: new generation requires new native production metadata. Session RED -> GREEN52/52 task-9-fresh-video-green.log.

31. `2026-10-20-short-drama-implementation:298` — Ruling: reuse just-completed focused/native results for identical affected bytes rather than rerun costly media only for task-done formatting — latest user verification policy forbids redundant broad checks without new risk — cost if wrong: task closure is manually recorded with exact existing logs; final broad units/types/build separately verify current branch.

32. `2026-10-20-series-production-implementation:5` — Ruling: applyStoryState returns Promise<StoryStateCommitV1> — use the existing portable productionValueDigest/WebCrypto instead of adding Node crypto or a second hashing algorithm to the pure application layer — cost is callers await the deterministic result; no I/O/model/clock dependency introduced.

33. `2026-10-20-series-production-implementation:6` — Ruling: define each strict downstream context/plan/journal/delivery schema in the task that first produces it (T2–T5), rather than placeholder fields in T1 — preserve narrow types and avoid obsolete duplicate contracts — cost is the complete contract set is not available before its producer exists.

34. `2026-10-20-series-production-implementation:16` — Ruling: a separate BoundedSeriesScriptAdapter uses the existing accounted TextGenerationPort rather than the conversation-oriented creation SDK adapter — no root conversation or additional schema wrapper may be appended outside the fixed actual input byte budget — cost is a narrow dedicated text adapter, not a second model execution/accounting owner.

35. `2026-10-20-series-production-implementation:24` — Ruling: immutable preparation and production plan records are separate native facts under the same original root identity, not backfilled approved bytes — media/adoption digests cannot exist before outputs — cost is the coordinator must retain original per-node plan identity when attaching the production graph (T4/T5).

36. `2026-10-20-series-production-implementation:25` — Ruling: keep existing CreationAuxiliaryModelCalls.reserveSharedCall rather than add a second model debit — it already uses the same CreationOperationService root CAS — cost is T7 must wire series text execution to that original owner exactly once; these tests do not claim Main reachability.

37. `2026-10-20-series-production-implementation:28` — Ruling: reuse the just-completed full direct regression for the identical committed bytes instead of repeat it only to populate task-done — follow verification rule against redundant repeats — cost is a manual completion ledger entry rather than the helper's auto line.

38. `2026-10-20-series-production-implementation:35` — Ruling: classify series-runs-v1 as an owner lease and add the exact same reviewed name to native record.rs — coordination can validate root session/admission records while holding its own CAS; leaf rank would risk inverse ordering — cost is a narrow filesystem guard change requiring host rebuild/verify. Updated only the corresponding reviewed_source_sha256 after reviewing source namespace+test diff. Initial build command omitted required --host and did not build; current correct host build/verify is running.

39. `2026-10-20-series-production-implementation:36` — Ruling: coordinator returns pending/settled durable run outcome; final SeriesDelivery is built by T5 — UNKNOWN and child review are not completed deliveries — cost is a narrow intermediate result type rather than returning an inaccurate delivery from T4.

40. `2026-10-20-series-production-implementation:48` — Ruling: generic Agent session recovery remains unchanged — its status interruption handling delegates real runs to the existing kernel, while this task implements durable series run recovery — cost is T5/T7 must register the series definition/owner on that existing resume path and verify actual entry reachability; no special parallel queue or session interpreter added.

41. `2026-10-20-series-production-implementation:67` — Ruling: complete the dependent pure contracts while T5's native entry/assembly integration remains open, then verify T5/T6 through that shared native route — the approved plan splits those contracts from T7 Main wiring; no task is marked complete on component tests alone — cost is overlapping active ledger entries until the native pilot passes.

42. `2026-10-20-series-production-implementation:82` — Ruling: native test roots and lease directories must use real canonical paths — native authority correctly rejected the temp symlink alias; fixed only fixture roots, no production guard relaxation — cost if wrong: fixture setup fails closed.

43. `2026-10-20-series-production-implementation:100` — Ruling: plan.publish means publish newly prepared versions and retain the original exact publication for a wholly adopted unchanged version — republishing unchanged adopted claims would destroy reusable native lineage and requires needless global write — cost if wrong: unchanged all-adopt requests return their existing immutable version rather than a redundant new revision; a changed definition/recipe falls back to normal explicitly granted publication.

44. `2026-10-20-series-production-implementation:107` — Ruling: consolidate the old Style sidebar slot into Materials, retaining its internal destination and quick-use route, with Material files / Styles categories in the same page — latest explicit user request overrides earlier requirement to preserve the separate style label, while preserving entry position/navigation count/layout — cost if wrong: the old style slot is now named Materials; direct style-use still opens its style category.

45. `2026-10-20-series-production-implementation:114` — Ruling: a distinct direct/approved operation on an already completed work may enter working after exact document and current intent checks, without changing the original terminal operation, document, policy or allowance — execution-only voice changes have no document edit to reopen the session — cost if wrong: a newly authorized operation can start at the retained stage; replay of the old operation still reconciles only. Controller failure RED reproduced the native voice pilot failure; Controller/session direct regressions GREEN2 files67/67.

46. `2026-10-20-series-production-implementation:115` — Ruling: bump the reference compiler to production-references-2 and keep custody hashes/view IDs out of actual prompts, retaining them in proof projections — moving identical bytes must not silently change what the model is asked to draw — cost if wrong: incompatible unreleased internal seals cannot resume; original source/media bytes remain. Prompt/reference/snapshot regressions GREEN, no obsolete runtime kept.

47. `2026-10-20-series-production-implementation:116` — Ruling: native voice-only repair freezes the original completed producer, canonical screenplay and exact pinned provider; only voice fields and disabling repeat asset publication are allowed — derive exact speech/speaking-video nodes, at most3 under one originally granted paid round — cost if wrong: broader edits, postprocess local reuse or a missing original grant fail before SDK effects rather than expanding the plan. Never republish unchanged assets during repair.

48. `2026-10-20-series-production-implementation:117` — Ruling: current canonical dialogue must retain its original selection/mix/timing and use existing typed lock edits before task-owned byte rematerialization; explicit unrelated audio/visual protection is not bypassed — cost if wrong: a still-protected work is rejected before reserving a paid round. Generated dialogue is relocked in the completed work; A's actual unchanged bytes are verified and reused.

49. `2026-10-20-series-production-implementation:128` — Ruling: a fresh current production execution may detach completed old phase/stage-review CURRENT pointers while retaining exact old operation, approval/allowance and immutable historical composition seal — otherwise same-work typed edits or execution-only voice changes cannot start without replaying stale phase proofs — cost if wrong: a new explicitly authorized operation enters its own phase; no old operation is reopened or old evidence deleted. Controller/session/phase regression79/79 PASS task-6-next-phase-green.log.

50. `2026-10-20-series-production-implementation:129` — Ruling: canonical screenplay authority reference stays stable in the work while Snapshot.screenplay retains the newly adopted local input copy — identical byte adoption must not rewrite locked source provenance — cost if wrong: two distinct references with explicit responsibilities, not a second screenplay source of truth. Actual native prepare RED -> GREEN1/1 task-6-canonical-adoption-green.log.

51. `2026-10-20-series-production-implementation:130` — Ruling: fresh full one-click removes prior production metadata along with prior continuity, keeping retained source/media/history — obsolete producer seals must not change a new original generation into voice repair — cost if wrong: new generation requires new native production metadata. Session RED -> GREEN52/52 task-9-fresh-video-green.log.

52. `2026-10-20-series-production-implementation:140` — Ruling: reuse just-completed focused/native results for identical affected bytes rather than rerun costly media only for task-done formatting — latest user verification policy forbids redundant broad checks without new risk — cost if wrong: task closure is manually recorded with exact existing logs; final broad units/types/build separately verify current branch.

53. `2026-10-20-series-production-implementation:143` — Final: Ruling: genuine perceptual/human evidence set aside — still externally pending and gated, controlled evidence never becomes user acceptance — cost if wrong: real multi-episode activation remains unavailable until genuine sample acceptance.

54. `2026-10-20-series-production-implementation:144` — Final: Ruling: simultaneous/nonhuman speakers and complex scene/action set aside — first-phase characterized routes reject rather than downgrade — cost if wrong: broader scenes need later explicit capability and samples.

55. `2026-10-20-series-production-implementation:145` — Final: Ruling: blind resubmission of uncertain repair set aside — keep original ID/cost, fix initial-production original-job recovery instead — cost if wrong: unknown repair remains visible and needs original-job observation.

56. `2026-10-20-series-production-implementation:146` — Final: Ruling: whole-series revised reassembly set aside — retain exact historical Root and stale assessment rather than silently change accepted outputs — cost if wrong: group republishing needs a later native selection/publication operation.

57. `2026-10-20-series-production-implementation:147` — Final: Ruling: legacy format compatibility set aside — unreleased upgrade policy supersedes old dual-runtime requirement, preserve user sources/media — cost if wrong: incompatible old task state is read-only/retired.

58. `2026-10-20-series-production-implementation:148` — Final: Ruling: release gates/performance set aside — this is development evidence, not Candidate/release proof — cost if wrong: deployment must still satisfy its own release gates.

59. `2026-10-20-series-production-implementation:163` — Ruling: portable asset snapshots are materialized through existing individually authorized workspace.mkdir/export/import actions, with the header written last; assets.export reports snapshot-ready and explicitly says no directory has been written — this preserves established path grants and local command recovery rather than deriving hidden filesystem effects under a different action — cost if wrong: an interrupted sequence remains visibly incomplete and requires the original authorized file actions; import still requires the complete exact closure.

60. `2026-10-20-series-production-implementation:164` — Ruling: a read-only selected-project grant is an explicit compact collapsed control within existing task controls, not model input or a new settings page; archive/rebind cannot use it as foreign write authority — cost if wrong: missing/moved/revoked projects reject at Main and native closure reads.

61. `2026-10-20-series-production-implementation:165` — Ruling: register media metadata once through the deterministic decoder and bind it in the original immutable native command intent; later publication admission reads that original proof and rechecks current Main scope while the payload independently verifies every byte — recursive re-probing while a source/target stream is locked would deadlock; no Agent JSON can supply the measured metadata — cost if wrong: new bytes/digest need a new registration, VFR needs explicit normalization.

62. `2026-10-20-series-production-implementation:166` — Ruling: keep historical product-entry captures untouched and build explicitly current-contract UNIT data from their review content; these are neither compatibility adapters nor release evidence — cost if wrong: current UI unit assertions must be corrected without rewriting historical captures.

63. `2026-10-20-series-production-implementation:final` — Ruling: native pilot diagnostics use their own test temporary roots rather than ignored plan directories — fresh checkouts must not depend on this chat's files; enabled actual I/O trace test1/1 and strict types pass; no expensive media rerun for log-path-only edits — cost if wrong: test diagnostics may need relocation, production media behavior is unchanged.

## Deferred minors

独立 reviewer 未提出单独 Minor。上述明确待建能力属于范围/验收边界，保留其原裁定与代价，不改写为已完成。
