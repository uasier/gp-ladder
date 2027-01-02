import { DEFAULT_FILTERS, type FilterState, type HighlightRule, type SortDir, type SortKey, type StockRow } from "./types"

type NumericRange = { min: number | null; max: number | null }
type RetailRange = { min: number | null; max: number | null; minExclusive?: boolean; maxExclusive?: boolean }

const EMPTY_RANGE: NumericRange = { min: null, max: null }

const PCT_RANGES: Record<string, NumericRange> = {
  "0-5": { min: 0, max: 5 },
  "5-10": { min: 5, max: 10 },
  "10-15": { min: 10, max: 15 },
  "15+": { min: 15, max: null },
}

const TURNOVER_RANGES: Record<string, NumericRange> = {
  "0-5": { min: 0, max: 5 },
  "5-10": { min: 5, max: 10 },
  "10-20": { min: 10, max: 20 },
  "20+": { min: 20, max: null },
}

const RETAIL_RANGES: Record<string, RetailRange> = {
  out: { min: null, max: 0, maxExclusive: true },
  in: { min: 0, max: null, minExclusive: true },
  "-5-0": { min: -5, max: 0, maxExclusive: true },
  "0-5": { min: 0, max: 5, maxExclusive: true },
  "5-10": { min: 5, max: 10, maxExclusive: true },
  "10+": { min: 10, max: null },
}

const PRICE_RANGES: Record<string, NumericRange> = {
  "0-10": { min: 0, max: 10 },
  "10-20": { min: 10, max: 20 },
  "20-50": { min: 20, max: 50 },
  "50-100": { min: 50, max: 100 },
  "100+": { min: 100, max: null },
}

export function parseMetricNumber(value: unknown): number | null {
  if (value == null) return null
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  let text = (typeof value === "string" ? value : String(value)).trim()
  if (!text) return null
  if (text.charCodeAt(text.length - 1) === 37 && text.indexOf("%") === text.length - 1) {
    text = text.slice(0, -1).trim()
  } else if (text.includes("%")) {
    text = text.replace(/%/g, "").trim()
  }
  if (text.includes(",")) {
    text = text.replace(/,/g, "").trim()
  }
  if (!text || text === "-" || text === "--" || text === "None" || text === "null") return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

export function normalizeNumber(value: unknown): number {
  return parseMetricNumber(value) ?? 0
}

export function toNullableNumber(value: unknown): number | null {
  const text = String(value ?? "").trim()
  if (!text) return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

export function getPctRange(rangeValue: string): NumericRange {
  return PCT_RANGES[rangeValue] ?? EMPTY_RANGE
}

export function getTurnoverRange(rangeValue: string): NumericRange {
  return TURNOVER_RANGES[rangeValue] ?? EMPTY_RANGE
}

export function getRetailPresetRange(rangeValue: string): RetailRange {
  return RETAIL_RANGES[rangeValue] ?? EMPTY_RANGE
}

export function getPriceRange(rangeValue: string): NumericRange {
  return PRICE_RANGES[rangeValue] ?? EMPTY_RANGE
}

export const DAILY_PCT_MAX_DAYS = 15

export type DailyPctQuickPreset = {
  id: string
  label: string
  title: string
  days: number
  min: number
  max: number
}

export const DAILY_PCT_QUICK_PRESETS: DailyPctQuickPreset[] = [
  { id: "d3-0-2", label: "3天 0~2%", title: "连续 3 个交易日，每日涨幅均在 0%～2%（默认稳健小阳）", days: 3, min: 0, max: 2 },
  { id: "d3-1-5", label: "3天 1~5%", title: "连续 3 个交易日，每日涨幅均在 1%～5%（温和连阳）", days: 3, min: 1, max: 5 },
  { id: "d2-3-8", label: "2天 3~8%", title: "连续 2 个交易日，每日涨幅均在 3%～8%（短线强攻）", days: 2, min: 3, max: 8 },
  { id: "d5-0-5", label: "5天 0~5%", title: "连续 5 个交易日，每日涨幅均在 0%～5%（慢牛爬坡）", days: 5, min: 0, max: 5 },
]

export function isDailyPctFilterActive(
  filters: Pick<FilterState, "dailyPctDays" | "dailyPctMin" | "dailyPctMax">,
): boolean {
  return (
    filters.dailyPctDays !== null &&
    filters.dailyPctDays >= 1 &&
    (filters.dailyPctMin !== null || filters.dailyPctMax !== null)
  )
}

export function formatDailyPctFilterLabel(
  filters: Pick<FilterState, "dailyPctDays" | "dailyPctMin" | "dailyPctMax">,
): string {
  if (!isDailyPctFilterActive(filters)) return ""
  const days = filters.dailyPctDays!
  const { dailyPctMin: min, dailyPctMax: max } = filters
  if (min !== null && max !== null) return `连${days}天 ${min}~${max}%`
  if (min !== null) return `连${days}天 ≥${min}%`
  return `连${days}天 ≤${max}%`
}

export function parseDailyPctsRaw(raw: string | undefined, fallbackTodayPct: number | null): number[] {
  if (raw) {
    const parts = raw.split(",")
    const out: number[] = []
    for (let i = 0; i < parts.length; i += 1) {
      const num = parseMetricNumber(parts[i])
      if (num !== null) out.push(num)
    }
    if (out.length > 0) return out
  }
  return fallbackTodayPct !== null ? [fallbackTodayPct] : []
}

export type RecentUptrend = {
  days: 3 | 4 | 5
  totalPct: number
  upDays: number
  downDays: number
  flatDays: number
  hasPullback: boolean
  maxDrawdownPct: number
  score: number
}

/**
 * 识别最近 3–5 个连续交易日整体持续上涨趋势（允许中间或末日出现温和回调）：
 * - 优先匹配最长满足条件的窗口（5 > 4 > 3），且起始日必须收涨（p[0] > 0）；
 * - 窗口复利累计涨幅 >= 2.0%，多数交易日上涨（3日>=2阳、4日>=3阳、5日>=3阳）；
 * - 回撤受控：无单日深跌（<= -4%）、无连续 2 日下跌、末日较窗口高点回撤 <= 3.0%、
 *   过程不深破起点（>= -1.0%），且末日收盘严格高于首日收盘（剔除首日脉冲后阴跌）；
 * - 整体线性回归斜率为正，且 4–5 日窗口末日高于中点。
 */
export function detectRecentUptrend(dailyPcts: readonly number[]): RecentUptrend | null {
  const len = dailyPcts.length
  if (len < 3) return null
  const windows: Array<5 | 4 | 3> = [5, 4, 3]
  for (let w = 0; w < windows.length; w += 1) {
    const k = windows[w]
    if (len < k) continue
    const start = len - k
    const firstPct = dailyPcts[start]
    if (!Number.isFinite(firstPct) || firstPct <= 0) continue

    let valid = true
    let upDays = 0
    let downDays = 0
    let flatDays = 0
    let prevDown = false
    const curve: number[] = new Array(k + 1)
    curve[0] = 1
    let peak = 1
    let minAfterStart = Infinity

    for (let i = 0; i < k; i += 1) {
      const pct = dailyPcts[start + i]
      if (!Number.isFinite(pct) || pct <= -4.0) {
        valid = false
        break
      }
      if (pct > 0) {
        upDays += 1
        prevDown = false
      } else if (pct < 0) {
        if (prevDown) {
          valid = false
          break
        }
        downDays += 1
        prevDown = true
      } else {
        flatDays += 1
        prevDown = false
      }
      const nextVal = curve[i] * (1 + pct / 100)
      curve[i + 1] = nextVal
      if (nextVal > peak) peak = nextVal
      if (nextVal < minAfterStart) minAfterStart = nextVal
    }
    if (!valid) continue

    const minUpDays = k === 3 ? 2 : 3
    if (upDays < minUpDays) continue

    const endVal = curve[k]
    const totalPct = (endVal - 1) * 100
    if (totalPct < 2.0) continue
    if (minAfterStart < 0.99) continue
    if (endVal <= curve[1]) continue
    if (k >= 4 && endVal <= curve[Math.floor(k / 2)]) continue

    const maxDrawdownPct = peak > 0 ? ((peak - endVal) / peak) * 100 : 0
    if (maxDrawdownPct > 3.0 + 1e-9) continue

    // 最小二乘斜率分子（x = 0..k，均值为 k/2）
    const meanX = k / 2
    let slopeNum = 0
    for (let i = 0; i <= k; i += 1) {
      slopeNum += (i - meanX) * curve[i]
    }
    if (slopeNum <= 0) continue

    const score = totalPct * (0.7 + 0.3 * (upDays / k)) - maxDrawdownPct * 0.5
    return {
      days: k,
      totalPct,
      upDays,
      downDays,
      flatDays,
      hasPullback: downDays > 0,
      maxDrawdownPct,
      score,
    }
  }
  return null
}

export function formatUptrendSummary(trend: RecentUptrend): string {
  const sign = trend.totalPct > 0 ? "+" : ""
  const shape =
    trend.downDays > 0
      ? `${trend.upDays}阳${trend.downDays}阴`
      : trend.flatDays > 0
        ? `${trend.upDays}阳${trend.flatDays}平`
        : `${trend.upDays}连阳`
  return `${trend.days}日趋势 ${sign}${trend.totalPct.toFixed(1)}% · ${shape}`
}

type RowMetrics = {
  days: number
  pctTotal: number | null
  avgPct: number
  avgPctNullable: number | null
  avgTurnover: number
  avgTurnoverNullable: number | null
  todayPct: number | null
  dailyPcts: number[] | null
  uptrendComputed: boolean
  uptrend: RecentUptrend | null
  profitRatioComputed: boolean
  profitRatio: number | null
  conc70Computed: boolean
  conc70: number | null
  sealSecondsComputed: boolean
  sealSeconds: number | null
  openGainPct: number | null
  bodyPct: number | null
  todayTurnover: number | null
  turnTotal: number | null
  volumeRatio: number | null
  price: number | null
  closePrice: number | null
  livePrice: number | null
  liveHigh: number | null
  snapHigh: number | null
  retail: number | null
  industry: string
  nameUpper: string
  codeUpper: string
  isSt: boolean
  normalizedCode: string
}

const rowMetricsCache = new WeakMap<StockRow, RowMetrics>()

function parseVolumeRatioRaw(raw: string | undefined): number | null {
  if (!raw) return null
  const text = raw.trim()
  if (!text) return null
  const value = Number(text)
  return Number.isFinite(value) && value >= 0 ? value : null
}

function getRowMetrics(item: StockRow): RowMetrics {
  const cached = rowMetricsCache.get(item)
  if (cached) return cached

  const days = Number(item["连涨天数"]) || 0
  const safeDays = days > 1 ? days : 1
  const pctTotal = parseMetricNumber(item["连续涨跌幅"])
  const turnTotal = parseMetricNumber(item["累计换手率"])
  const annotatedAvgPct = parseMetricNumber(item["平均涨幅/天"])
  const avgPctNullable = annotatedAvgPct !== null ? annotatedAvgPct : pctTotal !== null ? pctTotal / safeDays : null
  const avgPct = avgPctNullable ?? 0
  const annotatedAvgTurnover = parseMetricNumber(item["平均换手/天"])
  const avgTurnoverNullable =
    annotatedAvgTurnover !== null ? annotatedAvgTurnover : turnTotal !== null ? turnTotal / safeDays : null
  const avgTurnover = avgTurnoverNullable ?? 0
  const livePrice = parseMetricNumber(item["现价"])
  const closePrice = parseMetricNumber(item["收盘价(元)"])
  const nameRaw = String(item["股票简称"] || "")
  const codeRaw = String(item["股票代码"] || "")

  const todayPct = parseMetricNumber(item["今日涨跌幅"])
  const metrics: RowMetrics = {
    days,
    pctTotal,
    avgPct,
    avgPctNullable,
    avgTurnover,
    avgTurnoverNullable,
    todayPct,
    dailyPcts: null,
    uptrendComputed: false,
    uptrend: null,
    profitRatioComputed: false,
    profitRatio: null,
    conc70Computed: false,
    conc70: null,
    sealSecondsComputed: false,
    sealSeconds: null,
    openGainPct: parseMetricNumber(item["今开涨幅"]),
    bodyPct: parseMetricNumber(item["实体涨幅"]),
    todayTurnover: parseMetricNumber(item["今日换手率"]),
    turnTotal,
    volumeRatio: parseVolumeRatioRaw(item["量比"]),
    price: livePrice !== null ? livePrice : closePrice,
    closePrice,
    livePrice,
    liveHigh: parseMetricNumber(item["今高"]),
    snapHigh: parseMetricNumber(item["最高价(元)"]),
    retail: parseMetricNumber(item["散户指数"]),
    industry: item["所属行业"] || "未知",
    nameUpper: nameRaw.toUpperCase(),
    codeUpper: codeRaw.toUpperCase(),
    isSt: isStStock(nameRaw),
    normalizedCode: normalizeStockCode(codeRaw),
  }
  rowMetricsCache.set(item, metrics)
  return metrics
}

function getRowDailyPcts(m: RowMetrics, item: StockRow): number[] {
  if (m.dailyPcts === null) {
    m.dailyPcts = parseDailyPctsRaw(item["近日涨幅"], m.todayPct)
  }
  return m.dailyPcts
}

function getRowUptrend(m: RowMetrics, item: StockRow): RecentUptrend | null {
  if (!m.uptrendComputed) {
    m.uptrend = detectRecentUptrend(getRowDailyPcts(m, item))
    m.uptrendComputed = true
  }
  return m.uptrend
}

function getRowProfitRatio(m: RowMetrics, item: StockRow): number | null {
  if (!m.profitRatioComputed) {
    m.profitRatio = parseMetricNumber(item["筹码获利盘"])
    m.profitRatioComputed = true
  }
  return m.profitRatio
}

function getRowConc70(m: RowMetrics, item: StockRow): number | null {
  if (!m.conc70Computed) {
    m.conc70 = parseMetricNumber(item["筹码集中度"])
    m.conc70Computed = true
  }
  return m.conc70
}

function getRowSealSeconds(m: RowMetrics, item: StockRow): number | null {
  if (!m.sealSecondsComputed) {
    m.sealSeconds = parseSealSeconds(item["首次封板"])
    m.sealSecondsComputed = true
  }
  return m.sealSeconds
}

export function getAvgTurnover(item: StockRow): number {
  return getRowMetrics(item).avgTurnover
}

export function getAvgTurnoverNullable(item: StockRow): number | null {
  return getRowMetrics(item).avgTurnoverNullable
}

export function getAvgPct(item: StockRow): number {
  return getRowMetrics(item).avgPct
}

export function getRetailIndex(item: StockRow): number | null {
  return getRowMetrics(item).retail
}

export function getTodayPct(item: StockRow): number | null {
  return getRowMetrics(item).todayPct
}

/** 获取标的截至最新交易日的连续逐日涨幅序列（旧 -> 新）。 */
export function getRecentDailyPcts(item: StockRow): number[] {
  return getRowDailyPcts(getRowMetrics(item), item)
}

/** 获取标的最近 3–5 日整体持续上涨趋势识别结果（WeakMap 惰性缓存）。 */
export function getRecentUptrend(item: StockRow): RecentUptrend | null {
  return getRowUptrend(getRowMetrics(item), item)
}

/** 按趋势窗口天数（5日 > 4日 > 3日）分组，避免回调股在卡片视图中被埋在 0 天组。 */
export function groupByUptrendDays(list: StockRow[]): { day: number; items: StockRow[] }[] {
  const grouped = new Map<number, StockRow[]>()
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    const day = getRowUptrend(getRowMetrics(item), item)?.days ?? 0
    let bucket = grouped.get(day)
    if (!bucket) {
      bucket = []
      grouped.set(day, bucket)
    }
    bucket.push(item)
  }
  return [...grouped.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, items]) => ({ day, items }))
}

/** 校验标的最近 N 个连续交易日是否每天涨幅均落在 [min, max] 含边界区间内。 */
export function matchesConsecutiveDailyPct(
  dailyPcts: readonly number[],
  days: number,
  min: number | null,
  max: number | null,
): boolean {
  if (days < 1 || (min === null && max === null)) return true
  if (min !== null && max !== null && min > max) return false
  if (dailyPcts.length < days) return false
  const start = dailyPcts.length - days
  for (let i = start; i < dailyPcts.length; i += 1) {
    const pct = dailyPcts[i]
    if (min !== null && pct < min) return false
    if (max !== null && pct > max) return false
  }
  return true
}

export function getOpenGainPct(item: StockRow): number | null {
  return getRowMetrics(item).openGainPct
}

export function getBodyPct(item: StockRow): number | null {
  return getRowMetrics(item).bodyPct
}

export function getTodayTurnover(item: StockRow): number | null {
  return getRowMetrics(item).todayTurnover
}

export function getVolumeRatio(item: StockRow): number | null {
  return getRowMetrics(item).volumeRatio
}

export function formatVolumeRatio(item: StockRow): string {
  const value = getRowMetrics(item).volumeRatio
  return value === null ? "--" : `${value.toFixed(2)} 倍`
}

export function getPrice(item: StockRow): number | null {
  return getRowMetrics(item).price
}

export const NEAR_DAY_HIGH_RATIO = 0.005

export function getHighPrice(item: StockRow): number | null {
  const m = getRowMetrics(item)
  return m.liveHigh !== null ? m.liveHigh : m.snapHigh
}

function isNearDayHighMetrics(m: RowMetrics, ratio: number): boolean {
  let price: number | null
  let high: number | null
  if (m.livePrice !== null || m.liveHigh !== null) {
    price = m.livePrice
    high = m.liveHigh
  } else {
    price = m.closePrice
    high = m.snapHigh
  }
  if (price === null || high === null || high <= 0) return false
  return Math.abs(high - price) / high <= ratio + 1e-12
}

/** 现价视为当日最高：与今高相差不超过 0.5%。实时与快照口径成对匹配，缺行情时不算。 */
export function isNearDayHigh(item: StockRow, ratio = NEAR_DAY_HIGH_RATIO): boolean {
  return isNearDayHighMetrics(getRowMetrics(item), ratio)
}

function shouldHighlightMetrics(m: RowMetrics, rule: HighlightRule): boolean {
  if (m.retail === null || m.retail >= rule.retailMax) return false
  if (m.todayTurnover === null || m.todayTurnover >= rule.todayTurnoverMax) return false
  if (m.avgPctNullable === null || m.avgPctNullable <= rule.avgPctMin) return false
  return true
}

export function shouldHighlight(item: StockRow, rule: HighlightRule): boolean {
  return shouldHighlightMetrics(getRowMetrics(item), rule)
}

export function isStStock(name: string | undefined): boolean {
  if (!name) return false
  for (let i = 0; i < name.length - 1; i += 1) {
    const c0 = name.charCodeAt(i)
    if (c0 === 83 || c0 === 115) {
      const c1 = name.charCodeAt(i + 1)
      if (c1 === 84 || c1 === 116) return true
    }
  }
  return false
}

export function pctClass(value: number | null | undefined): "up" | "down" | "flat" {
  const v = value ?? 0
  return v > 0 ? "up" : v < 0 ? "down" : "flat"
}

export function buildDetailUrl(code: string | undefined): string {
  const trimmed = normalizeStockCode(code)
  if (!trimmed) return "#"
  const market = trimmed.startsWith("92") || trimmed.startsWith("4") || trimmed.startsWith("8")
    ? "bj"
    : trimmed.startsWith("6") || trimmed.startsWith("5") || trimmed.startsWith("900")
      ? "sh"
      : "sz"
  return `https://quote.eastmoney.com/${market}${trimmed}.html`
}

export function normalizeStockCode(code: string | undefined): string {
  if (!code) return ""
  if (code.length === 6) {
    let allDigits = true
    for (let i = 0; i < 6; i += 1) {
      const c = code.charCodeAt(i)
      if (c < 48 || c > 57) {
        allDigits = false
        break
      }
    }
    if (allDigits) return code
  }
  return String(code).match(/\d{6}/)?.[0] ?? ""
}

/** 同花顺行情市场号：沪/科创 17，深/创业 33，北交所新代码 151，旧代码 145。 */
export function tonghuashunMarketId(code: string | undefined): string | null {
  const trimmed = normalizeStockCode(code)
  if (!trimmed) return null
  const first = trimmed.charCodeAt(0)
  if (first === 54) return "17"
  if (first === 48 || first === 51) return "33"
  if (trimmed.startsWith("92")) return "151"
  if (first === 52 || first === 56) return "145"
  return null
}

/** 同花顺手机个股页。市场前缀与 stockpage.10jqka.com.cn 的移动端跳转一致。 */
export function buildTonghuashunPageUrl(code: string | undefined): string {
  const trimmed = normalizeStockCode(code)
  const market = tonghuashunMarketId(trimmed)
  if (!trimmed || !market) return "#"
  const prefix = market === "17" || market === "33" ? "hs" : market
  return `https://m.10jqka.com.cn/stockpage/${prefix}_${trimmed}/`
}

/** 唤起同花顺 App 个股分时页。webid=2205 为行情页。 */
export function buildTonghuashunAppUrl(code: string | undefined): string {
  const trimmed = normalizeStockCode(code)
  const market = tonghuashunMarketId(trimmed)
  if (!trimmed || !market) return ""
  const client = `client.html?action=ymtz^webid=2205^stockcode=${trimmed}^marketid=${market}`
  return `amihexin://command=gotopage&clientUrl=${client}`
}

export function groupByDays(list: StockRow[]): { day: number; items: StockRow[] }[] {
  const grouped = new Map<number, StockRow[]>()
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    const day = getRowMetrics(item).days
    let bucket = grouped.get(day)
    if (!bucket) {
      bucket = []
      grouped.set(day, bucket)
    }
    bucket.push(item)
  }
  return [...grouped.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, items]) => ({ day, items }))
}

export function uniqueDays(rows: StockRow[]): number[] {
  const set = new Set<number>()
  for (let i = 0; i < rows.length; i += 1) set.add(getRowMetrics(rows[i]).days)
  return [...set].sort((a, b) => b - a)
}

export function countByDay(rows: StockRow[]): Record<number, number> {
  const counts: Record<number, number> = {}
  for (let i = 0; i < rows.length; i += 1) {
    const day = getRowMetrics(rows[i]).days
    counts[day] = (counts[day] ?? 0) + 1
  }
  return counts
}

export function daysFromCounts(counts: Record<number, number>, keep?: number | null): number[] {
  const days = new Set(Object.keys(counts).map(Number))
  if (keep != null) days.add(keep)
  return [...days].sort((a, b) => b - a)
}

export function topIndustriesFromCounts(
  counts: ReadonlyMap<string, number>,
  limit = 12,
  keep?: string | null,
): { name: string; count: number }[] {
  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }))
  if (keep && keep !== "all" && !ranked.some((item) => item.name === keep)) {
    ranked.push({ name: keep, count: counts.get(keep) ?? 0 })
  }
  return ranked
}

export function topIndustries(
  rows: StockRow[],
  limit = 12,
  keep?: string | null,
): { name: string; count: number }[] {
  const counts = new Map<string, number>()
  for (let i = 0; i < rows.length; i += 1) {
    const name = getRowMetrics(rows[i]).industry
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return topIndustriesFromCounts(counts, limit, keep)
}

/** 统计芯片数量时去掉自身条件，避免点开后变成 0。 */
export function filtersWithoutFacet(
  filters: FilterState,
  facet: "exactDay" | "industry",
): FilterState {
  if (facet === "exactDay") return { ...filters, exactDay: null }
  return { ...filters, industry: "all" }
}

export function countMoreFilters(filters: FilterState): number {
  let count = 0
  if (filters.pctRange !== "all") count += 1
  if (filters.turnoverRange !== "all") count += 1
  if (filters.volumeRatioMin != null || filters.volumeRatioMax != null) count += 1
  if (filters.pctTotalMin != null || filters.pctTotalMax != null) count += 1
  if (filters.todayPctMin != null || filters.todayPctMax != null) count += 1
  if (isDailyPctFilterActive(filters)) count += 1
  if (filters.priceRange !== "all") count += 1
  if (filters.priceMin != null || filters.priceMax != null) count += 1
  if (filters.turnTotalMin != null || filters.turnTotalMax != null) count += 1
  if (filters.retailRange !== "all") count += 1
  if (filters.retailMin != null || filters.retailMax != null) count += 1
  return count
}

export function hasActiveFilters(
  filters: FilterState,
  defaults: FilterState = DEFAULT_FILTERS,
): boolean {
  const dailyActive = isDailyPctFilterActive(filters)
  const defaultDailyActive = isDailyPctFilterActive(defaults)
  const dailyChanged =
    dailyActive !== defaultDailyActive ||
    (dailyActive &&
      (filters.dailyPctDays !== defaults.dailyPctDays ||
        filters.dailyPctMin !== defaults.dailyPctMin ||
        filters.dailyPctMax !== defaults.dailyPctMax))
  return (
    filters.excludeSt !== defaults.excludeSt ||
    filters.onlyHighlight !== defaults.onlyHighlight ||
    filters.todayPctMin !== null ||
    filters.todayPctMax !== null ||
    dailyChanged ||
    filters.recentUptrend !== defaults.recentUptrend ||
    filters.uptrendWithPullback !== defaults.uptrendWithPullback ||
    filters.retailRange !== "all" ||
    filters.industry !== "all" ||
    filters.keyword.trim() !== "" ||
    filters.exactDay !== null ||
    filters.minDays > 0 ||
    filters.pctRange !== "all" ||
    filters.turnoverRange !== "all" ||
    filters.volumeRatioMin !== null ||
    filters.volumeRatioMax !== null ||
    filters.priceRange !== "all" ||
    filters.priceMin !== null ||
    filters.priceMax !== null ||
    filters.pctTotalMin !== null ||
    filters.pctTotalMax !== null ||
    filters.turnTotalMin !== null ||
    filters.turnTotalMax !== null ||
    filters.retailMin !== null ||
    filters.retailMax !== null ||
    filters.nearDayHigh
  )
}

function compareNullable(a: number | null, b: number | null, dir: SortDir = "desc"): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return dir === "asc" ? a - b : b - a
}

function parseSealSeconds(raw: string | undefined): number | null {
  if (!raw) return null
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  const ss = m[3] ? Number(m[3]) : 0
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || !Number.isFinite(ss)) return null
  return hh * 3600 + mm * 60 + ss
}

function compareBySort(a: StockRow, b: StockRow, sort: SortKey, dir: SortDir): number {
  switch (sort) {
    case "days":
      return dir === "asc"
        ? getRowMetrics(a).days - getRowMetrics(b).days
        : getRowMetrics(b).days - getRowMetrics(a).days
    case "strategyScore": {
      const ma = getRowMetrics(a)
      const mb = getRowMetrics(b)
      const cmp = compareNullable(getRowProfitRatio(ma, a), getRowProfitRatio(mb, b), dir)
      if (cmp !== 0) return cmp
      const ca = getRowConc70(ma, a)
      const cb = getRowConc70(mb, b)
      if (ca != null && cb != null && ca !== cb) return ca - cb
      return compareNullable(ma.pctTotal, mb.pctTotal, dir)
    }
    case "profitRatio":
      return compareNullable(
        getRowProfitRatio(getRowMetrics(a), a),
        getRowProfitRatio(getRowMetrics(b), b),
        dir,
      )
    case "firstSeal": {
      // 封板越早越强：默认 desc 时早封排前，切到 asc 时晚封排前；缺失值始终垫底
      const sa = getRowSealSeconds(getRowMetrics(a), a)
      const sb = getRowSealSeconds(getRowMetrics(b), b)
      return compareNullable(sa, sb, dir === "desc" ? "asc" : "desc")
    }
    case "openGainPct":
      return compareNullable(getRowMetrics(a).openGainPct, getRowMetrics(b).openGainPct, dir)
    case "trendPct": {
      const ma = getRowMetrics(a)
      const mb = getRowMetrics(b)
      const ua = getRowUptrend(ma, a)
      const ub = getRowUptrend(mb, b)
      const cmp = compareNullable(ua?.totalPct ?? null, ub?.totalPct ?? null, dir)
      if (cmp !== 0) return cmp
      const scoreCmp = compareNullable(ua?.score ?? null, ub?.score ?? null, dir)
      if (scoreCmp !== 0) return scoreCmp
      return compareNullable(ma.pctTotal, mb.pctTotal, dir)
    }
    case "pct":
      return compareNullable(getRowMetrics(a).pctTotal, getRowMetrics(b).pctTotal, dir)
    case "todayPct":
      return compareNullable(getRowMetrics(a).todayPct, getRowMetrics(b).todayPct, dir)
    case "bodyPct":
      return compareNullable(getBodyPct(a), getBodyPct(b), dir)
    case "avgPct":
      return compareNullable(getRowMetrics(a).avgPctNullable, getRowMetrics(b).avgPctNullable, dir)
    case "avgTurnover":
      return compareNullable(getRowMetrics(a).avgTurnoverNullable, getRowMetrics(b).avgTurnoverNullable, dir)
    case "todayTurnover":
      return compareNullable(getRowMetrics(a).todayTurnover, getRowMetrics(b).todayTurnover, dir)
    case "volumeRatio":
      return compareNullable(getRowMetrics(a).volumeRatio, getRowMetrics(b).volumeRatio, dir)
    case "retail":
      return compareNullable(getRowMetrics(a).retail, getRowMetrics(b).retail, dir)
    case "price":
      return compareNullable(getRowMetrics(a).price, getRowMetrics(b).price, dir)
    case "close":
      return compareNullable(getRowMetrics(a).closePrice, getRowMetrics(b).closePrice, dir)
  }
}

export type FilterCriteria = Omit<FilterState, "sort" | "viewMode">

type CompiledCommonFilter = {
  keyword: string
  minDays: number
  excludeSt: boolean
  onlyHighlight: boolean
  nearDayHigh: boolean
  hasPctTotal: boolean
  pctTotalMin: number | null
  pctTotalMax: number | null
  hasTodayPct: boolean
  todayPctMin: number | null
  todayPctMax: number | null
  hasDailyPct: boolean
  dailyPctDays: number
  dailyPctMin: number | null
  dailyPctMax: number | null
  recentUptrend: boolean
  uptrendWithPullback: boolean
  hasVolumeRatio: boolean
  volumeRatioMin: number | null
  volumeRatioMax: number | null
  hasPriceFilter: boolean
  hasPricePreset: boolean
  presetPriceMin: number | null
  presetPriceMax: number | null
  priceMin: number | null
  priceMax: number | null
  hasTurnTotal: boolean
  turnTotalMin: number | null
  turnTotalMax: number | null
  hasRetailFilter: boolean
  retailPreset: RetailRange | null
  retailMin: number | null
  retailMax: number | null
  hasPctRange: boolean
  pctMin: number | null
  pctMax: number | null
  hasTurnoverRange: boolean
  turnoverMin: number | null
  turnoverMax: number | null
}

function compileCommonFilter(filters: FilterCriteria): CompiledCommonFilter {
  const { min: pctMin, max: pctMax } = getPctRange(filters.pctRange)
  const { min: turnoverMin, max: turnoverMax } = getTurnoverRange(filters.turnoverRange)
  const { min: presetPriceMin, max: presetPriceMax } = getPriceRange(filters.priceRange)
  const hasPricePreset = Boolean(filters.priceRange && filters.priceRange !== "all")
  const retailPreset =
    filters.retailRange && filters.retailRange !== "all"
      ? getRetailPresetRange(filters.retailRange)
      : null
  return {
    keyword: filters.keyword.trim().toUpperCase(),
    minDays: filters.minDays,
    excludeSt: filters.excludeSt,
    onlyHighlight: filters.onlyHighlight,
    nearDayHigh: filters.nearDayHigh,
    hasPctTotal: filters.pctTotalMin !== null || filters.pctTotalMax !== null,
    pctTotalMin: filters.pctTotalMin,
    pctTotalMax: filters.pctTotalMax,
    hasTodayPct: filters.todayPctMin !== null || filters.todayPctMax !== null,
    todayPctMin: filters.todayPctMin,
    todayPctMax: filters.todayPctMax,
    hasDailyPct: isDailyPctFilterActive(filters),
    dailyPctDays: filters.dailyPctDays ?? 0,
    dailyPctMin: filters.dailyPctMin,
    dailyPctMax: filters.dailyPctMax,
    recentUptrend: filters.recentUptrend,
    uptrendWithPullback: filters.uptrendWithPullback,
    hasVolumeRatio: filters.volumeRatioMin !== null || filters.volumeRatioMax !== null,
    volumeRatioMin: filters.volumeRatioMin,
    volumeRatioMax: filters.volumeRatioMax,
    hasPriceFilter: hasPricePreset || filters.priceMin !== null || filters.priceMax !== null,
    hasPricePreset,
    presetPriceMin,
    presetPriceMax,
    priceMin: filters.priceMin,
    priceMax: filters.priceMax,
    hasTurnTotal: filters.turnTotalMin !== null || filters.turnTotalMax !== null,
    turnTotalMin: filters.turnTotalMin,
    turnTotalMax: filters.turnTotalMax,
    hasRetailFilter: Boolean(retailPreset) || filters.retailMin !== null || filters.retailMax !== null,
    retailPreset,
    retailMin: filters.retailMin,
    retailMax: filters.retailMax,
    hasPctRange: filters.pctRange !== "all",
    pctMin,
    pctMax,
    hasTurnoverRange: filters.turnoverRange !== "all",
    turnoverMin,
    turnoverMax,
  }
}

function matchesCommon(item: StockRow, m: RowMetrics, c: CompiledCommonFilter, rule: HighlightRule): boolean {
  if (m.days < c.minDays) return false
  if (c.excludeSt && m.isSt) return false
  if (c.keyword && !m.nameUpper.includes(c.keyword) && !m.codeUpper.includes(c.keyword)) return false
  if (c.hasPctTotal) {
    if (m.pctTotal === null) return false
    if (c.pctTotalMin !== null && m.pctTotal < c.pctTotalMin) return false
    if (c.pctTotalMax !== null && m.pctTotal > c.pctTotalMax) return false
  }
  if (c.hasTodayPct) {
    if (m.todayPct === null) return false
    if (c.todayPctMin !== null && m.todayPct < c.todayPctMin) return false
    if (c.todayPctMax !== null && m.todayPct > c.todayPctMax) return false
  }
  if (c.hasDailyPct && !matchesConsecutiveDailyPct(getRowDailyPcts(m, item), c.dailyPctDays, c.dailyPctMin, c.dailyPctMax)) {
    return false
  }
  if (c.recentUptrend) {
    const uptrend = getRowUptrend(m, item)
    if (!uptrend) return false
    if (c.uptrendWithPullback && !uptrend.hasPullback) return false
  }
  if (c.hasVolumeRatio) {
    if (m.volumeRatio === null) return false
    if (c.volumeRatioMin !== null && m.volumeRatio < c.volumeRatioMin) return false
    if (c.volumeRatioMax !== null && m.volumeRatio > c.volumeRatioMax) return false
  }
  if (c.nearDayHigh && !isNearDayHighMetrics(m, NEAR_DAY_HIGH_RATIO)) return false
  if (c.hasPriceFilter) {
    if (m.price === null) return false
    if (c.hasPricePreset) {
      if (c.presetPriceMin !== null && m.price < c.presetPriceMin) return false
      if (c.presetPriceMax !== null && m.price >= c.presetPriceMax) return false
    }
    if (c.priceMin !== null && m.price < c.priceMin) return false
    if (c.priceMax !== null && m.price > c.priceMax) return false
  }
  if (c.hasTurnTotal) {
    if (m.turnTotal === null) return false
    if (c.turnTotalMin !== null && m.turnTotal < c.turnTotalMin) return false
    if (c.turnTotalMax !== null && m.turnTotal > c.turnTotalMax) return false
  }
  if (c.hasRetailFilter) {
    if (m.retail === null) return false
    if (c.retailPreset) {
      if (
        c.retailPreset.min !== null &&
        (c.retailPreset.minExclusive ? m.retail <= c.retailPreset.min : m.retail < c.retailPreset.min)
      ) {
        return false
      }
      if (
        c.retailPreset.max !== null &&
        (c.retailPreset.maxExclusive ? m.retail >= c.retailPreset.max : m.retail > c.retailPreset.max)
      ) {
        return false
      }
    }
    if (c.retailMin !== null && m.retail < c.retailMin) return false
    if (c.retailMax !== null && m.retail > c.retailMax) return false
  }
  if (c.hasPctRange) {
    if (m.avgPctNullable === null) return false
    if (c.pctMin !== null && m.avgPctNullable < c.pctMin) return false
    if (c.pctMax !== null && m.avgPctNullable >= c.pctMax) return false
  }
  if (c.hasTurnoverRange) {
    if (m.avgTurnoverNullable === null) return false
    if (c.turnoverMin !== null && m.avgTurnoverNullable < c.turnoverMin) return false
    if (c.turnoverMax !== null && m.avgTurnoverNullable >= c.turnoverMax) return false
  }
  if (c.onlyHighlight && !shouldHighlightMetrics(m, rule)) return false
  return true
}

export type FacetedFilterResult = {
  filtered: StockRow[]
  dayCounts: Record<number, number>
  dayTotal: number
  industryCounts: Map<string, number>
  industryTotal: number
}

/** 单遍同时计算过滤结果、连涨天数分面计数与行业分面计数，省去 2 遍全量扫描和中间数组。 */
export function filterAndCountFacets(
  data: StockRow[],
  filters: FilterCriteria,
  rule: HighlightRule,
  includeDayCounts = true,
): FacetedFilterResult {
  const common = compileCommonFilter(filters)
  const filtered: StockRow[] = []
  const dayCounts: Record<number, number> = {}
  const industryCounts = new Map<string, number>()
  let dayTotal = 0
  let industryTotal = 0
  const { exactDay, industry } = filters

  for (let i = 0; i < data.length; i += 1) {
    const item = data[i]
    const m = getRowMetrics(item)
    if (!matchesCommon(item, m, common, rule)) continue
    const matchesDay = exactDay === null || m.days === exactDay
    const matchesIndustry = industry === "all" || m.industry === industry
    if (matchesDay && matchesIndustry) {
      filtered.push(item)
    }
    if (includeDayCounts && matchesIndustry) {
      dayCounts[m.days] = (dayCounts[m.days] ?? 0) + 1
      dayTotal += 1
    }
    if (matchesDay) {
      industryCounts.set(m.industry, (industryCounts.get(m.industry) ?? 0) + 1)
      industryTotal += 1
    }
  }

  return { filtered, dayCounts, dayTotal, industryCounts, industryTotal }
}

export function filterRows(
  data: StockRow[],
  filters: FilterState,
  rule: HighlightRule,
): StockRow[] {
  const common = compileCommonFilter(filters)
  const { exactDay, industry } = filters
  const out: StockRow[] = []
  for (let i = 0; i < data.length; i += 1) {
    const item = data[i]
    const m = getRowMetrics(item)
    if (exactDay !== null && m.days !== exactDay) continue
    if (industry !== "all" && m.industry !== industry) continue
    if (!matchesCommon(item, m, common, rule)) continue
    out.push(item)
  }
  return out
}

export function sortRows(rows: StockRow[], sort: SortKey, dir: SortDir = "desc"): StockRow[] {
  return [...rows].sort((a, b) => compareBySort(a, b, sort, dir))
}

export function filterAndSort(
  data: StockRow[],
  filters: FilterState,
  rule: HighlightRule,
  dir: SortDir = "desc",
): StockRow[] {
  return filterRows(data, filters, rule).sort((a, b) => compareBySort(a, b, filters.sort, dir))
}
