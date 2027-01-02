export type ShowcaseShot = {
  src: string
  alt: string
  cap: string
  title: string
}

export const SHOWCASE_SHOTS: ShowcaseShot[] = [
  {
    src: "./screenshots/lxsz.jpg",
    alt: "连涨天梯界面：本机行情库全市场连涨、7 大量化策略与 260 日 K 线 CYQ 筹码分屏",
    cap: "三栏沉浸式工作台，覆盖全市场连涨与 7 大策略，右侧直看 20 / 45 / 90 / 260 日前复权 K 线与 CYQ 筹码分布峰。",
    title: "连涨天梯",
  },
  {
    src: "./screenshots/zt.jpg",
    alt: "涨停天梯界面：东方财富涨停池按连板高度分档",
    cap: "按连板高度排列，清晰标注首封时间、炸板次数、板块热度与早盘干净首板策略。",
    title: "涨停天梯",
  },
  {
    src: "./screenshots/jjzt.jpg",
    alt: "昨日涨停界面：昨天涨停、今日竞价后红盘且涨幅 2% 至 8%",
    cap: "融入策略页「昨涨今红」，跟踪昨日涨停且今日竞价红盘 2%–8% 标的并支持多维组合筛选。",
    title: "昨日涨停",
  },
  {
    src: "./screenshots/analysis.jpg",
    alt: "DeepSeek 短线分析：个股动能、量价与 0 到 100 短线评分",
    cap: "DeepSeek 真 SSE 流式复盘结合量价与 CYQ 筹码给出 0–100 短线评分，支持多股档案对比。",
    title: "短线分析",
  },
]

/** 0 也是有效下标，不能用 `Number(x) || 0`。 */
export function parseShowcaseIndex(value: string | null, length = SHOWCASE_SHOTS.length): number | null {
  if (value == null || value === "") return null
  const index = Number(value)
  if (!Number.isInteger(index) || index < 0 || index >= length) return null
  return index
}

export function showcaseOnFlags(index: number, length = SHOWCASE_SHOTS.length): boolean[] {
  return Array.from({ length }, (_, i) => i === index)
}
