import type { BoardKind, StockRow } from "./types"
import { getPrice, normalizeStockCode, tonghuashunMarketId } from "./stock"
import { countWatchAlerts, watchAlertStatus } from "./watchRow"

export type WatchSource = BoardKind | "manual"

export type WatchEntry = {
  code: string
  name: string
  industry: string
  addedDate: string
  addedPrice: number
  reason: string
  source: string
  group?: string
  targetPrice?: number | null
  stopPrice?: number | null
  createdAt: string
  updatedAt: string
}

export type WatchlistView = {
  items: WatchEntry[]
  count: number
}

export type BatchWatchAddResult = {
  view: WatchlistView
  added: number
  skipped: string[]
}

export type WatchAlertStatus = "hit-target" | "hit-stop" | null

export type WatchQuote = {
  code: string
  name: string
  price: number | null
  changePct: number | null
  quoteAt: string
  industry?: string
  open?: number | null
  high?: number | null
  low?: number | null
  prevClose?: number | null
  turnover?: number | null
  volumeRatio?: number | null
  amount?: number | null
  pe?: number | null
  retailPct?: number | null
  retailAmount?: number | null
  riseDays?: number | null
  risePct?: number | null
  riseTurnover?: number | null
  limitDays?: number | null
  limitPct?: number | null
  limitTurnover?: number | null
  limitStat?: string
}

export type WatchInput = {
  code: string
  name: string
  industry: string
  addedDate: string
  addedPrice: number
  reason: string
  source: WatchSource
  group?: string
  targetPrice?: number | null
  stopPrice?: number | null
}

export type WatchDraft = {
  code: string
  name: string
  industry: string
  addedDate: string
  addedPrice: string
  reason: string
  source: WatchSource
  group: string
  targetPrice: string
  stopPrice: string
}

export type WatchSortKey =
  | "addedDate"
  | "addedPrice"
  | "name"
  | "code"
  | "group"
  | "market"
  | "industry"
  | "source"
  | "change"
  | "todayPct"
  | "price"
  | "targetPrice"
  | "stopPrice"
  | "alert"
  | "riseDays"
  | "limitDays"
  | "turnover"
  | "volumeRatio"
  | "amount"
  | "reason"
  | "quoteAt"

const NUMERIC_SORT_KEYS = new Set<WatchSortKey>([
  "addedPrice",
  "change",
  "todayPct",
  "price",
  "targetPrice",
  "stopPrice",
  "alert",
  "riseDays",
  "limitDays",
  "turnover",
  "volumeRatio",
  "amount",
])

export type WatchSortDir = "asc" | "desc"

export const WATCH_REASON_PRESETS = [
  "连板观察",
  "趋势跟随",
  "低位转强",
  "事件催化",
  "回封确认",
  "板块龙头",
] as const

export const WATCH_GROUP_PRESETS = [
  "核心龙头",
  "低吸观察",
  "趋势中军",
  "打板备选",
  "已止盈",
] as const

export const WATCH_PRICE_MIN = 0.01
export const WATCH_PRICE_MAX = 100000
export const WATCH_REASON_MAX = 200
export const WATCH_NAME_MAX = 32
export const WATCH_GROUP_MAX = 20
export const WATCH_BATCH_MAX = 50
export const WATCH_DATE_MIN = "1990-01-01"

const SOURCE_LABEL: Record<string, string> = {
  lxsz: "连涨天梯",
  zt: "涨停连板",
  jjzt: "昨日涨停",
  manual: "手动添加",
}

export function localDateString(date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

export function shanghaiDateString(nowMs = Date.now()): string {
  const shifted = new Date(nowMs + 8 * 60 * 60 * 1000)
  const year = shifted.getUTCFullYear()
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0")
  const day = String(shifted.getUTCDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

export function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

export function isWatchCode(code: string): boolean {
  return /^\d{6}$/.test(code) && tonghuashunMarketId(code) != null
}

export function parsePriceInput(value: string): number | null {
  const text = value.trim()
  if (!/^\d+(\.\d{1,4})?$/.test(text)) return null
  const price = Number(text)
  if (!Number.isFinite(price) || price < WATCH_PRICE_MIN || price > WATCH_PRICE_MAX) return null
  return Math.round(price * 10000) / 10000
}

export function formatWatchPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "--"
  return value.toFixed(2)
}

export function formatSignedPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "--"
  const sign = value > 0 ? "+" : ""
  return `${sign}${value.toFixed(2)}%`
}

export function sourceLabel(source: string): string {
  return SOURCE_LABEL[source] || "其他"
}

export function blankDraft(today = localDateString()): WatchDraft {
  return {
    code: "",
    name: "",
    industry: "",
    addedDate: today,
    addedPrice: "",
    reason: "",
    source: "manual",
    group: "",
    targetPrice: "",
    stopPrice: "",
  }
}

export function draftFromStock(item: StockRow, source: BoardKind, today = localDateString()): WatchDraft {
  const price = getPrice(item)
  return {
    code: normalizeStockCode(item["股票代码"]),
    name: String(item["股票简称"] || "").trim(),
    industry: String(item["所属行业"] || "").trim(),
    addedDate: today,
    addedPrice: price != null && price >= WATCH_PRICE_MIN ? price.toFixed(2) : "",
    reason: "",
    source,
    group: "",
    targetPrice: "",
    stopPrice: "",
  }
}

const watchZhCollator = new Intl.Collator("zh-CN")

export function formatDraftPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ""
  const fixed4 = value.toFixed(4)
  return fixed4.replace(/(\.\d{2,}?)0+$/, "$1")
}

export function entryToDraft(entry: WatchEntry): WatchDraft {
  const source = entry.source === "lxsz" || entry.source === "zt" || entry.source === "jjzt"
    ? entry.source
    : "manual"
  return {
    code: entry.code,
    name: entry.name,
    industry: entry.industry,
    addedDate: entry.addedDate,
    addedPrice: formatDraftPrice(entry.addedPrice),
    reason: entry.reason,
    source,
    group: (entry.group || "").trim(),
    targetPrice: formatDraftPrice(entry.targetPrice),
    stopPrice: formatDraftPrice(entry.stopPrice),
  }
}

export function applyReasonPreset(reason: string, preset: string): string {
  const text = reason.trim()
  if (!text) return preset
  const parts = text.split(/[、,，]/).map((part) => part.trim())
  if (parts.includes(preset)) return reason
  const next = `${text}、${preset}`
  return [...next].length <= WATCH_REASON_MAX ? next : reason
}

export function validateWatchDraft(draft: WatchDraft, today?: string): string | null {
  const maxDate = today ?? (localDateString() >= shanghaiDateString() ? localDateString() : shanghaiDateString())
  const code = draft.code.trim()
  if (!/^\d{6}$/.test(code)) return "股票代码需为 6 位数字"
  if (!isWatchCode(code)) return "暂不支持该股票代码"
  const name = draft.name.trim()
  if (!name) return "请填写股票简称"
  if ([...name].length > WATCH_NAME_MAX) return `股票简称不能超过 ${WATCH_NAME_MAX} 字`
  if (/[\u0000-\u001f\u007f]/.test(name)) return "股票简称包含无效字符"
  if (!isValidDate(draft.addedDate)) return "自选日期无效"
  if (draft.addedDate < WATCH_DATE_MIN) return "自选日期过早"
  if (draft.addedDate > maxDate) return "自选日期不能晚于今天"
  if (!draft.addedPrice.trim()) return "请填写自选价格"
  if (parsePriceInput(draft.addedPrice) == null) return "自选价格需为 0.01 到 100000 之间的数字"
  const reason = draft.reason.replace(/\r\n?/g, "\n").trim()
  if (!reason) return "请填写自选原因"
  if ([...reason].length > WATCH_REASON_MAX) return `自选原因不能超过 ${WATCH_REASON_MAX} 字`
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) return "自选原因包含无效字符"
  const group = (draft.group ?? "").trim()
  if ([...group].length > WATCH_GROUP_MAX) return `分组名称不能超过 ${WATCH_GROUP_MAX} 字`
  if (/[\u0000-\u001f\u007f]/.test(group)) return "分组名称包含无效字符"
  const targetText = (draft.targetPrice ?? "").trim()
  const stopText = (draft.stopPrice ?? "").trim()
  const targetVal = targetText ? parsePriceInput(targetText) : null
  const stopVal = stopText ? parsePriceInput(stopText) : null
  if (targetText && targetVal == null) return "目标价需为 0.01 到 100000 之间的数字"
  if (stopText && stopVal == null) return "止损价需为 0.01 到 100000 之间的数字"
  if (targetVal != null && stopVal != null && stopVal >= targetVal) return "止损价需低于目标价"
  return null
}

export function draftToInput(draft: WatchDraft): WatchInput {
  const price = parsePriceInput(draft.addedPrice)
  if (price == null) throw new Error("自选价格无效")
  const targetText = (draft.targetPrice ?? "").trim()
  const stopText = (draft.stopPrice ?? "").trim()
  const targetPrice = targetText ? parsePriceInput(targetText) : null
  const stopPrice = stopText ? parsePriceInput(stopText) : null
  if (targetText && targetPrice == null) throw new Error("目标价无效")
  if (stopText && stopPrice == null) throw new Error("止损价无效")
  return {
    code: draft.code.trim(),
    name: draft.name.trim(),
    industry: draft.industry.trim(),
    addedDate: draft.addedDate,
    addedPrice: price,
    reason: draft.reason.replace(/\r\n?/g, "\n").trim(),
    source: draft.source,
    group: (draft.group ?? "").trim(),
    targetPrice,
    stopPrice,
  }
}

export { countWatchAlerts, watchAlertStatus }

export function watchAlertLabel(status: WatchAlertStatus): string {
  if (status === "hit-target") return "达目标"
  if (status === "hit-stop") return "触止损"
  return ""
}

export function formatAlertSummary(entry: WatchEntry, quote?: WatchQuote | null): string {
  const status = watchAlertStatus(entry, quote)
  if (status === "hit-target") return `达目标 ${formatWatchPrice(entry.targetPrice)}`
  if (status === "hit-stop") return `触止损 ${formatWatchPrice(entry.stopPrice)}`
  const parts: string[] = []
  if (entry.targetPrice != null && Number.isFinite(entry.targetPrice)) {
    parts.push(`目 ${formatWatchPrice(entry.targetPrice)}`)
  }
  if (entry.stopPrice != null && Number.isFinite(entry.stopPrice)) {
    parts.push(`止 ${formatWatchPrice(entry.stopPrice)}`)
  }
  return parts.join(" / ")
}

/** 从任意粘贴文本（支持空格、逗号、换行、sh/sz/bj 前后缀、括号夹杂名称）提取去重后的有效 6 位 A 股代码。 */
export function parseBatchWatchCodes(raw: string, max = WATCH_BATCH_MAX): string[] {
  if (!raw) return []
  const result: string[] = []
  const seen = new Set<string>()
  const re = /(?<![0-9.])(\d{6})(?![0-9]|\.\d)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(raw)) !== null) {
    const code = match[1]
    if (!isWatchCode(code) || seen.has(code)) continue
    seen.add(code)
    result.push(code)
    if (result.length >= max) break
  }
  return result
}

export function changeSinceAdded(addedPrice: number | null | undefined, current: number | null | undefined): number | null {
  if (addedPrice == null || current == null) return null
  if (!Number.isFinite(addedPrice) || !Number.isFinite(current) || addedPrice <= 0) return null
  return ((current - addedPrice) / addedPrice) * 100
}

export function filterWatchEntries(items: WatchEntry[], keyword: string): WatchEntry[] {
  const query = keyword.trim().toLowerCase()
  if (!query) return items
  return items.filter((item) =>
    item.code.toLowerCase().includes(query) ||
    item.name.toLowerCase().includes(query) ||
    item.industry.toLowerCase().includes(query) ||
    (item.group || "").toLowerCase().includes(query) ||
    item.reason.toLowerCase().includes(query),
  )
}

export function sortWatchEntries(
  items: WatchEntry[],
  quotes: Record<string, WatchQuote | undefined>,
  key: WatchSortKey,
  dir: WatchSortDir,
): WatchEntry[] {
  if (items.length <= 1) return [...items]
  const factor = dir === "asc" ? 1 : -1

  if (NUMERIC_SORT_KEYS.has(key)) {
    const decorated = items.map((item) => ({
      item,
      metric: watchMetric(item, quotes[item.code], key),
    }))
    decorated.sort((left, right) => {
      const a = left.metric
      const b = right.metric
      if (a == null && b != null) return 1
      if (a != null && b == null) return -1
      if (a != null && b != null && a !== b) return (a - b) * factor
      return tieBreakWatch(left.item, right.item)
    })
    return decorated.map((entry) => entry.item)
  }

  if (key === "addedDate") {
    return [...items].sort((left, right) => {
      const dateCmp = left.addedDate.localeCompare(right.addedDate)
      if (dateCmp !== 0) return dateCmp * factor
      const createdCmp = left.createdAt.localeCompare(right.createdAt)
      if (createdCmp !== 0) return createdCmp * factor
      return left.code.localeCompare(right.code)
    })
  }

  const decorated = items.map((item) => ({
    item,
    text: watchText(item, quotes[item.code], key),
  }))
  decorated.sort((left, right) => {
    const a = left.text
    const b = right.text
    if (a == null && b != null) return 1
    if (a != null && b == null) return -1
    if (a != null && b != null) {
      const cmp = watchZhCollator.compare(a, b)
      if (cmp !== 0) return cmp * factor
    }
    return tieBreakWatch(left.item, right.item)
  })
  return decorated.map((entry) => entry.item)
}

function tieBreakWatch(left: WatchEntry, right: WatchEntry): number {
  const created = right.createdAt.localeCompare(left.createdAt)
  if (created !== 0) return created
  return left.code.localeCompare(right.code)
}

export function watchMetric(
  entry: WatchEntry,
  quote: WatchQuote | undefined,
  key: WatchSortKey,
): number | null {
  if (key === "addedPrice") return Number.isFinite(entry.addedPrice) ? entry.addedPrice : null
  if (key === "change") return changeSinceAdded(entry.addedPrice, quote?.price)
  if (key === "todayPct") return finiteOrNull(quote?.changePct)
  if (key === "price") return finiteOrNull(quote?.price)
  if (key === "targetPrice") return finiteOrNull(entry.targetPrice)
  if (key === "stopPrice") return finiteOrNull(entry.stopPrice)
  if (key === "alert") {
    const status = watchAlertStatus(entry, quote)
    if (status === "hit-stop") return 2
    if (status === "hit-target") return 1
    if (entry.targetPrice != null || entry.stopPrice != null) return 0
    return null
  }
  if (key === "riseDays") return finiteOrNull(quote?.riseDays)
  if (key === "limitDays") return finiteOrNull(quote?.limitDays)
  if (key === "turnover") return finiteOrNull(quote?.turnover)
  if (key === "volumeRatio") return finiteOrNull(quote?.volumeRatio)
  if (key === "amount") return finiteOrNull(quote?.amount)
  return null
}

function finiteOrNull(value: number | null | undefined): number | null {
  return value == null || !Number.isFinite(value) ? null : value
}

function watchText(entry: WatchEntry, quote: WatchQuote | undefined, key: WatchSortKey): string | null {
  if (key === "name") return entry.name
  if (key === "code") return entry.code
  if (key === "group") return (entry.group || "").trim() || null
  if (key === "reason") return entry.reason
  if (key === "source") return sourceLabel(entry.source)
  if (key === "market") return watchMarketLabel(entry.code) || null
  if (key === "industry") return displayedIndustry(entry, quote) || null
  if (key === "quoteAt") return quote?.quoteAt.trim() || null
  return null
}

export function watchMarketLabel(code: string): string {
  const normalized = normalizeStockCode(code)
  if (!normalized) return ""
  const first = normalized.charCodeAt(0)
  if (first === 54) return "沪市"
  if (first === 51) return "创业板"
  if (first === 48) return "深市"
  if (first === 52 || first === 56 || normalized.startsWith("92")) return "北交所"
  return ""
}

export function displayedIndustry(entry: WatchEntry, quote?: WatchQuote | null): string {
  return (quote?.industry || entry.industry || "").trim()
}

export { formatAmount, newestQuoteAt, watchEntryToRow } from "./watchRow"

export function watchSortValue(key: WatchSortKey, dir: WatchSortDir): string {
  return `${key}:${dir}`
}

const SORT_KEYS = new Set<string>([
  "addedDate",
  "addedPrice",
  "name",
  "code",
  "group",
  "market",
  "industry",
  "source",
  "change",
  "todayPct",
  "price",
  "targetPrice",
  "stopPrice",
  "alert",
  "riseDays",
  "limitDays",
  "turnover",
  "volumeRatio",
  "amount",
  "reason",
  "quoteAt",
])

export function parseWatchSort(value: string): { key: WatchSortKey; dir: WatchSortDir } {
  const [key, dir] = value.split(":")
  const sortKey: WatchSortKey = SORT_KEYS.has(key) ? key as WatchSortKey : "addedDate"
  return { key: sortKey, dir: dir === "asc" ? "asc" : "desc" }
}
