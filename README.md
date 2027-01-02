# 连涨天梯（gp-ladder）

[![GitHub Release](https://img.shields.io/github/v/release/uasier/gp-ladder)](https://github.com/uasier/gp-ladder/releases)
[![License: MIT](https://img.shields.io/github/license/uasier/gp-ladder)](LICENSE)
[![platform](https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Android-0b0f17)](https://github.com/uasier/gp-ladder/releases)

开源的 A 股**全市场连涨 / 涨停天梯 / 7 大内置量化策略 / 自选池**工作台（macOS · Windows · Android · Web）。以 SQLite WAL 本地行情库智能增量同步全市场日线，叠加东方财富实时行情、涨停池与昨日涨停，支持 260 日前复权 K 线 + CYQ 筹码分布诊断、移动端手势与 DeepSeek 流式复盘。

Local-first A-share consecutive-gain rankings, East Money real-time quotes & limit-up ladders, 7 built-in quantitative strategies, 260-day K-line with CYQ chip distribution, and DeepSeek streaming review — an open-source desktop, Android & Web terminal.

安装包见 [项目主页](https://uasier.github.io/gp-ladder/#download) 或 [GitHub Releases](https://github.com/uasier/gp-ladder/releases)。项目主页：[uasier.github.io/gp-ladder](https://uasier.github.io/gp-ladder/)

抓取在软件内部完成，不依赖本机 Python、uv 或仓库脚本。打开只读本地快照；点击「刷新」才会联网同步最新行情。

**本项目仅供学习交流**，不构成任何投资建议。详见文末[免责说明](#免责说明)。

## 下载

从 [GitHub Releases](https://github.com/uasier/gp-ladder/releases) 获取安装包：

- macOS：`gp-ladder_*_aarch64.dmg`（Apple Silicon）/ `gp-ladder_*_x64.dmg`（Intel）
- Windows：`gp-ladder_*_x64-setup.exe`（未签名，SmartScreen 可能提示「仍要运行」）
- Android：`gp-ladder_*_aarch64.apk`（固定发布证书签名，需允许「安装未知来源」）

应用内 **设置 → 关于** 可检查更新，并下载当前系统对应的安装包。

### macOS 提示「文件已损坏」

安装包没有 Apple 开发者公证。macOS 15 及以后（系统升级后尤其明显）会把这种情况显示成「已损坏，无法打开」，**不是**下载坏了。把「连涨天梯」拖进「应用程序」后，在「终端」执行：

```bash
xattr -cr /Applications/连涨天梯.app
codesign --force --deep --sign - /Applications/连涨天梯.app
open /Applications/连涨天梯.app
```

旧系统上的「右键 → 打开」在新系统上已经无效。`xattr` 去掉浏览器下载带来的隔离标记；`codesign` 给整个 `.app` 补上临时签名（v0.2.0 包里只有链接器签过可执行文件，Gatekeeper 会当成损坏）。

### Android 覆盖安装

从 v0.2.7 起，发布的 APK 使用同一张发布证书。已安装该版本或更新版本时，可以直接覆盖安装，应用设置和自选记录会保留。

v0.2.6 及更早的安装包在每次构建时生成新的测试证书，系统会提示签名冲突。从这些版本升级到 v0.2.7 时，仍需要卸载一次。卸载会清除本机数据，请先自行保留需要的配置。之后的版本不再需要为签名卸载。

发布证书的 SHA-256 指纹见 `src-tauri/gen/android/release-cert.sha256`。私钥只保存在维护者本机和 GitHub Actions Secrets 中，不进入仓库。丢失私钥后无法再覆盖安装，必须重新卸载。

## 界面预览

**连涨天梯** — 本机行情库的连涨榜叠加东方财富行情，按天数、行业、精选筛选。

![连涨天梯](docs/screenshots/lxsz.jpg)

**涨停天梯** — 本机行情库按收盘价计算连板高度，叠加东方财富涨停池封板资金、首封/末封时间与炸板次数。

![涨停天梯](docs/screenshots/zt.jpg)

**昨日涨停** — 昨天涨停，今日竞价后红盘且涨幅 2%–8%。

![昨日涨停](docs/screenshots/jjzt.jpg)

**DeepSeek 短线分析** — 右键个股，按 1–5 个交易日视角看盘，并给出 0–100 短线评分。

![短线分析](docs/screenshots/analysis.jpg)

## 环境

日常改前端只需 **Node 20+**。

Rust / Android / 安装包编译都在 GitHub Actions 上完成，不必在本机装 JDK、Android SDK 或交叉编译 target。`npm run tauri:build` 会转到云端，不会在本机生成数 GB 的 `src-tauri/target/`。

## 开发

```bash
npm install
npm test          # 前端单测（本机）
npm run dev       # 仅 Vite，不编译 Rust
```

全平台安装包（macOS arm64 / macOS x64 / Windows / Android APK）只在 GitHub 上编译：

```bash
npm run build:github
# 等同 npm run tauri:build / tauri:build:mac / tauri:build:win / tauri:android:build
# 或打开 Actions → Build → Run workflow
# 填已有 tag（如 v0.2.0）会把安装包挂到该 Release；留空只作为 Artifacts（保留 14 天）
```

推送 `v*` tag 同样会走 Build 工作流并上传 GitHub Release。本机直接 `tauri build` 会被拦截；确需本地出包时：`GP_LOCAL_BUILD=1 npm run tauri -- build --bundles app,dmg`。

清理本机已经产生的编译缓存：

```bash
npm run clean              # 删除 target / dist / release / Android build
npm run clean:toolchains   # 再删本机 Android SDK、Gradle 缓存、多余 Rust target
```

Rust 单测由 CI 在 GitHub 上跑。若硬盘允许、需要本机 `tauri dev`，再安装 Rust 1.77+；Android 真机热重载另需 JDK 17、Android SDK 与 NDK。

同一套前端的 Web 服务（默认端口 **40300**，会编译 Rust server，占用 `src-tauri/target/`）：

```bash
npm run server
# http://localhost:40300
```

设置与快照在本机应用目录（macOS：`~/Library/Application Support/com.gp.ladder.app/`）。

## 功能

- **智能增量同步与多源容错**：基于 SQLite WAL 本地行情库（连接池复用 + 多线程 CYQ 计算）计算全市场连涨、涨停连板与筹码指标，盘中单通道仅同步当日实时行情、盘后自动收盘定稿、休市/节假日零重复复用；涨停页支持轻量直拉，支持腾讯财经实时行情与日 K 自动降级
- **7 大内置量化策略工作台**：顶部「策略」板块一键切换 `筹码轻·蓄势突破`（支持切换「含已加速」）、`真空新高·低波慢牛`、`近3-5日趋势·震荡上行`（支持仅看含回调）、`稳健小阳·主力吸筹`、`昨涨今红·竞价接力`、`早盘强封·干净首板`、`低吸吸筹·控盘整理` 7 大策略，附带策略契合度评分与可折叠规则胶囊
- **现代终端工作台与移动端手势**：Obsidian 深炭黑 / Precision 暖纸白双主题、可折叠筛选栏、键盘 `↑↓`/`j`/`k` 连续切股（相邻日 K 静默预取零闪烁）、`W` 一键加自选、`/` 搜索与连续 N 日逐日涨幅速筛；移动端支持下拉刷新、左边缘滑出侧栏、左右横滑切板块与切股、K 线双指缩放与单指看盘、底部弹窗下滑关闭
- **260 日前复权 K 线与 CYQ 筹码诊断**：右侧分屏直看 20 / 45 / 90 / 260 日前复权 K 线（MA5/MA10/MA20 + 同屏右侧 CYQ 筹码峰 + 自选成本/目标/止损线）、筹码四维蓄势体检（获利盘/上方套牢分层/70%集中度/成本溢价/支撑阻力位）、板块热度透视、历史交易日回溯与两日对比、股东户数与股性评分
- **AI 流式复盘与快速选股**：兼容 DeepSeek、推理模型及本地 Ollama，支持真 SSE 逐字流式输出、默认单次调用合并评分、实时取消后端请求，以及带场景/评分筛选与多股并排对比的复盘档案
- **自选池与数据管理**：新版自选池卡片与表格双视图（含组合 KPI 盈亏概览、目标/止损价可视化游标尺、分组与批量导入/操作、首次到价提醒）、无损 JSON 备份恢复（自动排除 API Key），以及 HTML / CSV / JSON / Excel（`.xlsx`）导出
- **安全与更新**：macOS / Windows 桌面端自动通过系统密钥链保存 API Key，应用内升级内置零依赖 SHA-256 校验，支持运行日志与交易时段自动刷新

## AI 快速选股

先在当前榜单设置搜索、行业、量比等筛选条件，再点击顶部命令栏 **「AI 选股」**。系统会固定点击时的完整筛选列表及行情时间，交给已配置的 DeepSeek / OpenAI 兼容模型比较，按优先级展示最多 4 只候选及相对评分、入选理由、主要风险和观察条件。三个榜单都可使用；不足 4 只时按实际数量分析，空列表不发起请求。

候选较多时会分组比较，再汇总复评，全部候选都会进入初选。分析期间可收起窗口，从顶部「选股中…」重新打开查看进度或随时取消；完成后自动归档到顶部「档案」中，支持随时复查而不会重复调用模型。改变页面筛选不会影响已发起的这次分析。模型返回列表外代码、重复股票或不完整结果时，会提示失败并允许重试，不展示未经验证的候选。

提示词位于 **设置 → DeepSeek 智能模型 → AI 选股**，可单独修改或恢复默认，不改变原有个股分析与评分提示词。支持 `{scene}`（榜单）、`{count}`（本组数量）、`{limit}`（推荐数量）、`{quoteTime}`（行情时间）、`{stocks}`（候选行情 JSON）变量；即使删掉列表变量，后台也会补充候选数据。默认模板由前后端共用 `src-tauri/prompts/stock-pick.txt`。

模型使用配置中的接口地址、模型和 API Key。它仅依据提供的快照做相对比较，不会联网核实公告，评分不代表上涨概率；候选较多时可能产生多次模型调用。

## 仓库结构

```text
.
├── src/                 # React 界面
├── src-tauri/           # Rust 宿主：抓取、行情、快照、导出
│   ├── src/
│   │   ├── daily_quotes.rs # 指定交易日的沪深京行情
│   │   ├── market_db.rs # 本机行情库：连涨与涨停连板
│   │   ├── quotes.rs    # 东方财富实时行情
│   │   ├── pipeline.rs  # 刷新管线
│   │   └── ...
│   ├── gen/android/     # Tauri Android 工程（首次 `tauri android init`）
│   └── templates/ladder.html
├── docs/screenshots/    # README 界面截图
├── site/                # 下载官网（静态页面、版本清单）
├── deploy/website/      # 官网服务、Nginx 和部署说明
├── LICENSE
├── package.json
└── README.md
```

## 项目主页（GitHub Pages）

项目主页地址：<https://uasier.github.io/gp-ladder/>。通过 GitHub Actions 自动部署至 GitHub Pages，并在每次发布新版本时自动同步 GitHub Releases 清单；页面提供 macOS、Windows、Android 安装包直连下载、历史版本、更新说明、界面预览和安装帮助。

运行 `npm run site:build` 可在本地生成 `.site-dist/` 静态产物（运行 `node scripts/sync-releases.mjs` 可手动同步 `site/releases.json`）。如需自建国内镜像缓存节点，部署说明见 [自托管部署说明](deploy/website/README.md)。

## 发布

五份版本文件必须一致：`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`。

```bash
# 只校验
npm run version:check

# 同步版本文件到指定版本（不提交）
npm run version:set -- 0.2.0

# 同步版本、提交并打 annotated tag（不推送）
npm run release:tag -- 0.2.0
git push origin HEAD && git push origin v0.2.0
```

推送 `v*` tag 后，GitHub Actions 的 **Build** 工作流会先准备一份 Release 草稿，再并行构建 macOS arm64 / macOS x64 / Windows x64 / Android arm64。所有构建、macOS 签名检查及资源上传成功后，校验四个安装包与两份 macOS 更新归档的版本、大小和 SHA-256 元数据，再统一发布为最新版本。失败时草稿保持不公开，可修复后重跑失败任务。

发布说明放在 `docs/releases/vX.Y.Z.md`，工作流会自动使用；没有该文件时使用 GitHub 生成的说明。`npm run tauri:build` / `npm run build:github` 或在 Actions 里手动运行 Build：不填 tag 只保留 Artifacts；填已有 tag 则补传安装包，保留该 Release 的公开状态。

## 注意事项

- 行情同步需访问东方财富（`push2.eastmoney.com`、`push2delay.eastmoney.com`、`push2ex.eastmoney.com`、`push2his.eastmoney.com`、`datacenter-web.eastmoney.com`）、深交所（`www.szse.cn`）与腾讯财经备源（`qt.gtimg.cn`、`web.ifzq.gtimg.cn`）；AI 复盘需访问 `api.deepseek.com`（或自定义/本机 Ollama 地址）；检查更新需访问 `api.github.com`。
- 首次刷新要补齐最近交易日，会比平时慢；之后只补缺失的日期。接口若变更，日志会说明哪一天没更新，已有行情仍可用于计算。
- 历史行情不做逐只 K 线补全，沪市与北交所的部分历史开高低收可能缺失，缺失项显示 `--`。
- 安装包未做 Apple / Microsoft 公证。macOS 若提示「文件已损坏」，按上文终端命令处理，不要丢进废纸篓。Windows 如遇 SmartScreen，选择「仍要运行」。Android APK 需允许「安装未知来源」；发布包使用固定证书，从 v0.2.6 及更早版本升级仍需卸载一次，之后可覆盖安装。

## 免责说明

**本项目仅供学习交流。** 连涨天梯是开源的行情浏览与辅助分析工具，不得用于商业荐股或代客理财，**不是**证券公司、投资顾问或任何持牌金融机构提供的产品或服务。

- **不构成投资建议。** 界面中的榜单、筛选、精选标记、评分以及 DeepSeek 等模型生成的文字，仅为基于公开数据的展示与讨论，不构成买入、卖出、持有或任何证券投资建议，也不能替代独立研究与专业意见。
- **数据可能不准、延迟或中断。** 行情与榜单来自东方财富、深交所等第三方网站或接口，本软件不保证完整性、及时性或准确性，也不对数据源变更、限制访问或解析失败负责。
- **模型可能出错。** 短线分析由第三方大模型生成，可能遗漏、过时或编造事实，请自行核对原始行情与公告。
- **投资有风险。** 证券市场可能造成本金损失。是否交易、如何交易由使用者自行决定，并自行承担全部盈亏与法律责任。开发者、贡献者不对使用本软件导致的任何直接或间接损失负责。
- **合规由使用者自行判断。** 请遵守所在地证券、数据与软件使用相关法律法规，以及数据源网站的使用条款。

使用、下载或继续运行本软件，即表示已阅读并同意上述说明。

## 许可证

本项目采用 [MIT License](LICENSE) 发布。
