# onePix 项目主页

[中文](https://onepix-ai.github.io/onePix/) · [English](https://onepix-ai.github.io/onePix/?lang=en) · [GitHub Releases](https://github.com/OnePix-ai/onePix/releases)

## 本地预览

在仓库根目录执行 `node site/build.mjs`，然后打开 `dist/pages/index.html`。构建只用 Node.js，按清单复制站点文件，重新生成时会替换 `dist/pages`。

- 在 `index.html` 编辑中文正文和 `data-en` 对应的英文文案。提示词、画面切换和对话框在 `site.js`。
- 封面来自 `resources/template-sources/images`，中英文工作台图片和用户手册共用 `docs/user-guide/images/{zh,en}`。只用示例数据截图，检查文件名、账户和密钥等信息。
- 发版时在 [Releases](https://github.com/OnePix-ai/onePix/releases) 核实版本、签名状态、三个安装包和校验文件。同步更新下载区及 README 的版本说明。若安装包命名变化，同步调整 `check.mjs`。

## 检查和发布

已安装项目开发依赖和 Playwright 浏览器时，运行 `node site/check.mjs`。可通过 `BROWSER_BIN` 指定测试浏览器，通过 `PREVIEW_DIR` 指定已存在的截图目录。检查覆盖两种语言、五档视口、图片切换与放大、提示词复制、页内导航和下载地址格式。测试使用模拟剪贴板，不会覆盖本机剪贴板。

GitHub Pages 从 `gh-pages` 分支根目录发布。更新时在单独目录检出该分支，仅同步 `dist/pages/` 下的文件，包含 `.nojekyll`。检查文件清单并提交到该分支，保留已有历史。部署完成后打开两种语言的线上页面，核对图片与 Release 链接。
