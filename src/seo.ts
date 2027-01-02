import type { AppPage } from "./types"

/** 对外项目主页（GitHub Pages），搜索引擎与社交分享以此为准。 */
export const SITE_URL = "https://uasier.github.io/gp-ladder"

export const REPO_URL = "https://github.com/uasier/gp-ladder"

export const RELEASES_URL = `${REPO_URL}/releases`

/**
 * GitHub About 简介：出现在仓库页、GitHub 搜索，以及 Google 对 github.com 的摘要。
 * 上限 350 字符；中文名打头，附带 gp-ladder，避免和同名 LadderGP 科研仓库撞车。
 */
export const GITHUB_DESCRIPTION =
  "连涨天梯 (gp-ladder)：A股连涨榜、涨停天梯、7 大内置量化策略与昨日涨停工作台，支持 260 日 K 线与 CYQ 筹码诊断、自选提醒与 DeepSeek 流式复盘。Open-source A-share app for macOS / Windows / Android."

/** GitHub Topics，最多 20 个；英文精确匹配 github.com/topics/* 聚合页。 */
export const GITHUB_TOPICS = [
  "a-share",
  "a-shares",
  "china-stock",
  "china-stocks",
  "china-stock-market",
  "stock-market",
  "stock-analysis",
  "finance",
  "trading",
  "tauri",
  "tauri-v2",
  "rust",
  "react",
  "typescript",
  "vite",
  "android",
  "macos",
  "windows",
  "desktop-app",
  "deepseek",
] as const

export const SITE_NAME = "连涨天梯"

/** 首页 title：覆盖连涨、涨停、策略与筹码核心定位。 */
export const TITLE = "连涨天梯 - A股连涨、涨停梯队、量化策略与 CYQ 筹码工作台"

/** 首页 description：约 80–120 字，给百度/Google 摘要用。 */
export const DESCRIPTION =
  "连涨天梯是开源的 A 股桌面与 Android 行情工作台：智能增量同步全市场日线，内置 7 大量化策略、260 日 K 线与 CYQ 筹码诊断、自选池盈亏游标与 DeepSeek 流式复盘。"

export const KEYWORDS = [
  "连涨天梯",
  "涨停天梯",
  "量化策略",
  "CYQ筹码",
  "昨日涨停",
  "连涨榜",
  "涨停池",
  "连板",
  "同花顺",
  "东方财富",
  "A股",
  "短线",
  "gp-ladder",
].join(",")

export const OG_IMAGE_ALT = "连涨天梯：A股连涨、涨停、量化策略与 CYQ 筹码工作台"

export const OG_IMAGE_URL = `${SITE_URL}/og.png`

const BOARD_TITLE: Record<AppPage, string> = {
  lxsz: "连涨天梯 · A股连续上涨梯队",
  zt: "涨停天梯 · 连板高度与封板追踪",
  jjzt: "昨日涨停 · 竞价红盘 2%–8%",
  strategy: "策略选股 · 筹码轻蓄势与多策略扫描",
  watch: "自选池 · 连涨天梯",
}

const BOARD_DESCRIPTION: Record<AppPage, string> = {
  lxsz: "查看本机行情库计算的 A 股连续上涨梯队，叠加东方财富现价、涨跌幅、换手、成交额、流通市值与散户资金，按天数和行业筛选。",
  zt: "查看东方财富涨停池连板梯队，按连板高度分档，叠加当日行情与筛选。",
  jjzt: "查看昨天涨停、今日竞价后红盘且涨幅 2%–8% 的标的，跟踪回封与竞价强度。",
  strategy: "基于全市场本地行情库与 CYQ 筹码分布模型，按可切换策略一键筛选上方无密集套牢、单峰锁定、低乖离蓄势等高潜力形态。",
  watch: "查看本机自选池，记录加入日期、加入价格和自选原因，并对比当前现价。",
}

type MetaNode = { setAttribute: (name: string, value: string) => void }

export type DocumentLike = {
  title: string
  querySelector: (selector: string) => MetaNode | null
}

export function documentTitle(board: AppPage): string {
  return BOARD_TITLE[board]
}

export function documentDescription(board: AppPage): string {
  return BOARD_DESCRIPTION[board]
}

/** 切换榜单时同步浏览器标题与 description，便于分享与历史记录。 */
export function applyDocumentSeo(board: AppPage, doc?: DocumentLike | null): void {
  const target = doc ?? (typeof document === "undefined" ? null : document)
  if (!target) return
  target.title = documentTitle(board)
  target.querySelector('meta[name="description"]')?.setAttribute(
    "content",
    documentDescription(board),
  )
}

export function softwareJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    alternateName: ["gp-ladder", "涨停天梯", "昨日涨停"],
    applicationCategory: "FinanceApplication",
    operatingSystem: "macOS, Windows, Android",
    inLanguage: "zh-CN",
    description: DESCRIPTION,
    url: `${SITE_URL}/`,
    downloadUrl: RELEASES_URL,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "CNY",
    },
    author: {
      "@type": "Person",
      name: "uasier",
      url: "https://github.com/uasier",
    },
    screenshot: [
      `${REPO_URL}/raw/main/docs/screenshots/lxsz.jpg`,
      `${REPO_URL}/raw/main/docs/screenshots/zt.jpg`,
      `${REPO_URL}/raw/main/docs/screenshots/jjzt.jpg`,
      `${REPO_URL}/raw/main/docs/screenshots/analysis.jpg`,
    ],
  }
}

export const FAQ_ITEMS: { question: string; answer: string }[] = [
  {
    question: "连涨天梯是什么软件？",
    answer:
      "连涨天梯是开源的 A 股行情与策略工作台，可在 macOS、Windows 和 Android 上使用。它以 SQLite WAL 本地行情库智能增量同步全市场，内置 7 大量化策略、260 日前复权 K 线与 CYQ 筹码分布峰、自选池盈亏追踪及 DeepSeek 流式复盘，不构成投资建议。",
  },
  {
    question: "连涨、涨停、策略和自选池分别看什么？",
    answer:
      "连涨页追踪全市场连涨天数与连续每日涨幅；涨停页结合连板高度、首封时间与炸板次数；策略页内置筹码轻·蓄势突破、真空低波、3–5 日趋势、稳健小阳、昨涨今红、早盘首板、低吸吸筹 7 套量化筛选模型；自选池提供分组、批量导入、KPI 概览与目标/止损价提醒。",
  },
  {
    question: "数据从哪里来？需要一直联网吗？",
    answer:
      "行情与涨停池来自东方财富及交易所公开数据（支持腾讯备源自动降级），采用智能增量同步：盘中仅拉取当日单通道，盘后或休市零重复复用。打开软件只读本地快照，点击「刷新」才会联网同步。",
  },
  {
    question: "如何下载连涨天梯？",
    answer:
      "在项目主页下载区选择版本与系统，下载 macOS DMG、Windows 安装包或 Android APK。安装包直连 GitHub Releases 提供，应用内「设置 → 关于」也可检查更新。",
  },
  {
    question: "连涨天梯会给出买入卖出建议吗？",
    answer:
      "不会。榜单、筛选、精选标记、评分和模型生成的文字只供学习交流，不能替代独立研究或持牌投资顾问意见。",
  },
]

export function faqJsonLd() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ_ITEMS.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.answer,
      },
    })),
  }
}

export function robotsTxt(): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`
}

export function sitemapXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`
}
