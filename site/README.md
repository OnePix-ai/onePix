# onePix 项目主页

[中文](https://onepix-ai.github.io/onePix/) · [English](https://onepix-ai.github.io/onePix/?lang=en) · [GitHub Releases](https://github.com/OnePix-ai/onePix/releases)

## 发布安装包

正常发布正式版即可。网站按版本号大小挑选最高的稳定版，跳过草稿、预发布、RC、Beta 和非标准标签。仅本地打包或推送 Git 标签不会更新网站。

以 `v1.2.3` 为例，先将三个安装包上传到同一个 Release。

| 平台 | 安装包示例 |
| --- | --- |
| macOS Apple 芯片 | `onePix-1.2.3-mac-arm64.dmg` |
| macOS Intel | `onePix-1.2.3-mac-x64.dmg` |
| Windows x64 | `onePix-1.2.3-win-x64.exe` |

与桌面更新器一致，也接受扩展名前带 `-unsigned` 的文件。同时存在两种名称时优先普通文件名。网站会提示哪些版本标记为未签名。文件名无法证明签名或公证，签名详情请写入发行说明。

建议附上 `SHA256SUMS.txt`，每行采用 `sha256sum` 的摘要、两个空格和文件名。若已上传该文件，必须包含三个安装包各自唯一且匹配的记录。若未上传，网站会根据实际核过的三个文件提供带版本号的校验清单。部署前会逐个流式下载安装包，核对文件长度和 GitHub 记录的 SHA-256，安装包不会运行或进入网站。

## 自动部署与故障处理

- 常规 Release 发布或编辑由 [Check onePix release downloads](../.github/workflows/pages-release.yml) 只读预检。受保护的桌面发版使用仓库令牌，另由其工作流成功结束事件接入。
- [Publish onePix Pages](../.github/workflows/pages.yml) 只从 `main` 构建，不使用标签分支的部署脚本或上游工作流产物。官网源码、工作流或引用素材合入主干时也会自动部署。
- 每天 UTC 03:23 补查一次，覆盖迟到的安装包或较早提交上打的标签。自动检查发现版本及文件摘要均未变化时跳过部署。
- 缺包、摘要冲突、下载失败或意外降级会阻止部署，保留上一版网页。修复 Release 后，可在 [Actions](https://github.com/OnePix-ai/onePix/actions/workflows/pages.yml) 里选择 `Run workflow` 和 `main` 立即重试。若删除旧安装包，旧页面无法代为恢复文件。
- 仓库 Pages 的发布源为 GitHub Actions，`github-pages` 环境允许 `main`。仅部署步骤拥有 Pages 和身份令牌写权限，无需个人令牌。原 `gh-pages` 分支保留历史版本。

## 本地检查

从仓库根目录执行，建议使用 Node.js 24。

```sh
node --test site/releases.test.mjs
node site/build.mjs
node site/check.mjs
```

第一条使用内存中的测试样本。第二条联网读取 GitHub 公开版本和校验清单，生成 `dist/pages/index.html`，本地预览不下载大安装包。若本机使用代理，在 Node.js 参数中增加 `--use-env-proxy`。第三条需要项目开发依赖和 Playwright 浏览器。可设置 `BROWSER_BIN` 指定浏览器，设置 `PREVIEW_DIR` 保存预览图。检查覆盖中英文、五档视口和交互，使用模拟剪贴板。

- 中文正文和 `data-en` 英文在 `index.html`，下载区的模板字段由 `releases.mjs` 填入。提示词和画面切换在 `site.js`。
- 封面来自 `resources/template-sources/images`，截图来自 `docs/user-guide/images/{zh,en}`。只用示例数据截图，检查文件名、账户和密钥。
- 修改工作流后，复核并同步 `scripts/quality/provider-core/toolchain-policy.json` 中的工作流摘要和 Action 固定版本。
