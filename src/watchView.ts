import {
  changeSinceAdded,
  displayedIndustry,
  formatAlertSummary,
  sourceLabel,
  watchAlertStatus,
  watchMarketLabel,
  watchMetric,
  type WatchEntry,
  type WatchQuote,
  type WatchSortKey,
} from "./watchlist"

export const WATCH_PREFS_KEY = "gp_watch_table_prefs"
export const WATCH_PREFS_VERSION = 1

export type WatchViewMode = "cards" | "list"

export type WatchColumnId =
  | "code"
  | "name"
  | "group"
  | "market"
  | "industry"
  | "source"
  | "addedDate"
  | "addedPrice"
  | "price"
  | "alert"
  | "targetPrice"
  | "stopPrice"
  | "todayPct"
  | "sinceAdded"
  | "riseDays"
  | "limitDays"
  | "turnover"
  | "volumeRatio"
  | "amount"
  | "reason"
  | "quoteAt"

export type WatchColumnKind = "text" | "date" | "price" | "pct" | "int" | "number" | "amount"

export type WatchColumn = {
  id: WatchColumnId
  label: string
  kind: WatchColumnKind
  required?: boolean
  sortKey?: WatchSortKey
  unit?: string
  range?: boolean
}

export const WATCH_COLUMNS: WatchColumn[] = [
  { id: "code", label: "股票代码", kind: "text", required: true, sortKey: "code" },
  { id: "name", label: "股票简称", kind: "text", required: true, sortKey: "name" },
  { id: "group", label: "分组", kind: "text", sortKey: "group" },
  { id: "market", label: "市场", kind: "text", sortKey: "market" },
  { id: "industry", label: "行业", kind: "text", sortKey: "industry" },
  { id: "source", label: "来源", kind: "text", sortKey: "source" },
  { id: "addedDate", label: "自选日期", kind: "date", sortKey: "addedDate" },
  { id: "addedPrice", label: "自选价格", kind: "price", sortKey: "addedPrice", unit: "元", range: true },
  { id: "price", label: "现价", kind: "price", sortKey: "price", unit: "元", range: true },
  { id: "alert", label: "价格提醒", kind: "text", sortKey: "alert" },
  { id: "targetPrice", label: "目标价", kind: "price", sortKey: "targetPrice", unit: "元" },
  { id: "stopPrice", label: "止损价", kind: "price", sortKey: "stopPrice", unit: "元" },
  { id: "todayPct", label: "今日涨跌幅", kind: "pct", sortKey: "todayPct", unit: "%", range: true },
  { id: "sinceAdded", label: "自选以来收益", kind: "pct", sortKey: "change", unit: "%", range: true },
  { id: "riseDays", label: "连涨天数", kind: "int", sortKey: "riseDays", unit: "天", range: true },
  { id: "limitDays", label: "连板天数", kind: "int", sortKey: "limitDays", unit: "板" },
  { id: "turnover", label: "今日换手率", kind: "pct", sortKey: "turnover", unit: "%", range: true },
  { id: "volumeRatio", label: "量比", kind: "number", sortKey: "volumeRatio", range: true },
  { id: "amount", label: "成交额", kind: "amount", sortKey: "amount", unit: "元" },
  { id: "reason", label: "自选原因", kind: "text", sortKey: "reason" },
  { id: "quoteAt", label: "行情时间", kind: "text", sortKey: "quoteAt" },
]

const COLUMN_MAP = new Map<WatchColumnId, WatchColumn>(
  WATCH_COLUMNS.map((column) => [column.id, column]),
)
const COLUMN_IDS = new Set<string>(COLUMN_MAP.keys())

export const DEFAULT_WATCH_ORDER: WatchColumnId[] = WATCH_COLUMNS.map((column) => column.id)

export const DEFAULT_WATCH_HIDDEN: WatchColumnId[] = [
  "source",
  "targetPrice",
  "stopPrice",
  "limitDays",
  "turnover",
  "volumeRatio",
  "amount",
  "quoteAt",
]

export type WatchPrefs = {
  version: typeof WATCH_PREFS_VERSION
  view: WatchViewMode
  order: WatchColumnId[]
  hidden: WatchColumnId[]
}

export type WatchRangeKey = "addedPrice" | "price" | "todayPct" | "sinceAdded" | "riseDays" | "turnover" | "volumeRatio"

export type WatchRange = { min: string; max: string }

export type WatchAlertFilter = "" | "all" | "hit-target" | "hit-stop"
export type WatchPnlFilter = "" | "profit" | "loss"

export type WatchQuery = {
  keyword: string
  market: string
  industry: string
  group?: string
  onlyAlerts?: boolean
  alertFilter?: WatchAlertFilter
  pnlFilter?: WatchPnlFilter
  ranges: Partial<Record<WatchRangeKey, WatchRange>>
}

export const EMPTY_WATCH_QUERY: WatchQuery = {
  keyword: "",
  market: "",
  industry: "",
  group: "",
  onlyAlerts: false,
  alertFilter: "",
  pnlFilter: "",
  ranges: {},
}

const RANGE_SORT: Record<WatchRangeKey, WatchSortKey> = {
  addedPrice: "addedPrice",
  price: "price",
  todayPct: "todayPct",
  sinceAdded: "change",
  riseDays: "riseDays",
  turnover: "turnover",
  volumeRatio: "volumeRatio",
}

export function columnById(id: WatchColumnId): WatchColumn {
  const column = COLUMN_MAP.get(id)
  if (!column) throw new Error(`未知列 ${id}`)
  return column
}

export function defaultWatchPrefs(view: WatchViewMode = "list"): WatchPrefs {
  return {
    version: WATCH_PREFS_VERSION,
    view,
    order: [...DEFAULT_WATCH_ORDER],
    hidden: [...DEFAULT_WATCH_HIDDEN],
  }
}

export function visibleColumns(prefs: WatchPrefs): WatchColumnId[] {
  const hidden = new Set(prefs.hidden)
  return prefs.order.filter((id) => !hidden.has(id))
}

export function exportHeader(id: WatchColumnId): string {
  const column = columnById(id)
  return column.unit ? `${column.label}(${column.unit})` : column.label
}

export function loadWatchPrefs(raw: string | null, fallbackView: WatchViewMode = "list"): { prefs: WatchPrefs; repaired: boolean } {
  const fallback = defaultWatchPrefs(fallbackView)
  if (raw == null || !raw.trim()) return { prefs: fallback, repaired: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { prefs: fallback, repaired: true }
  }
  if (!parsed || typeof parsed !== "object") return { prefs: fallback, repaired: true }
  const record = parsed as Record<string, unknown>
  if (record.version !== WATCH_PREFS_VERSION) return { prefs: fallback, repaired: true }
  const view: WatchViewMode = record.view === "cards" || record.view === "list" ? record.view : fallback.view
  const order = sanitizeOrder(record.order)
  const hidden = sanitizeHidden(record.hidden, order)
  const repaired = view !== record.view || !sameIds(order, record.order) || !sameIds(hidden, record.hidden)
  return { prefs: { version: WATCH_PREFS_VERSION, view, order, hidden }, repaired }
}

export function serializeWatchPrefs(prefs: WatchPrefs): string {
  const normalized = loadWatchPrefs(JSON.stringify({ ...prefs, version: WATCH_PREFS_VERSION })).prefs
  return JSON.stringify(normalized)
}

function sanitizeOrder(value: unknown): WatchColumnId[] {
  if (!Array.isArray(value)) return [...DEFAULT_WATCH_ORDER]
  const seen = new Set<WatchColumnId>()
  const order: WatchColumnId[] = []
  for (const item of value) {
    if (typeof item !== "string" || !COLUMN_IDS.has(item) || seen.has(item as WatchColumnId)) continue
    const id = item as WatchColumnId
    seen.add(id)
    order.push(id)
  }
  for (const id of DEFAULT_WATCH_ORDER) {
    if (!seen.has(id)) order.push(id)
  }
  return order
}

function sanitizeHidden(value: unknown, order: WatchColumnId[]): WatchColumnId[] {
  if (!Array.isArray(value)) return [...DEFAULT_WATCH_HIDDEN]
  const allowed = new Set(order)
  const hidden: WatchColumnId[] = []
  for (const item of value) {
    if (typeof item !== "string" || !allowed.has(item as WatchColumnId)) continue
    const id = item as WatchColumnId
    if (columnById(id).required || hidden.includes(id)) continue
    hidden.push(id)
  }
  return hidden
}

function sameIds(next: WatchColumnId[], value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== next.length) return false
  return next.every((id, index) => value[index] === id)
}

export function moveColumn(order: WatchColumnId[], id: WatchColumnId, dir: -1 | 1): WatchColumnId[] {
  const index = order.indexOf(id)
  const target = index + dir
  if (index < 0 || target < 0 || target >= order.length) return order
  const next = [...order]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

export function toggleColumn(hidden: WatchColumnId[], id: WatchColumnId): WatchColumnId[] {
  if (columnById(id).required) return hidden.filter((item) => item !== id)
  return hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id]
}

export type WatchCell =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "number"; value: number; digits: number }
  | { kind: "date"; iso: string }

export function watchCell(id: WatchColumnId, entry: WatchEntry, quote?: WatchQuote | null): WatchCell {
  const column = columnById(id)
  if (column.kind === "date") {
    return entry.addedDate ? { kind: "date", iso: entry.addedDate } : { kind: "empty" }
  }
  if (column.kind === "text") {
    const text = textValue(id, entry, quote)
    return text ? { kind: "text", text } : { kind: "empty" }
  }
  const value = numericValue(id, entry, quote)
  if (value == null) return { kind: "empty" }
  const digits = column.kind === "int" ? 0 : 2
  return { kind: "number", value, digits }
}

function textValue(id: WatchColumnId, entry: WatchEntry, quote?: WatchQuote | null): string {
  if (id === "code") return entry.code
  if (id === "name") return entry.name
  if (id === "group") return (entry.group || "").trim()
  if (id === "market") return watchMarketLabel(entry.code)
  if (id === "industry") return displayedIndustry(entry, quote)
  if (id === "source") return sourceLabel(entry.source)
  if (id === "alert") return formatAlertSummary(entry, quote)
  if (id === "reason") return entry.reason
  if (id === "quoteAt") return quote?.quoteAt.trim() || ""
  return ""
}

function numericValue(id: WatchColumnId, entry: WatchEntry, quote?: WatchQuote | null): number | null {
  if (id === "sinceAdded") return watchMetric(entry, quote ?? undefined, "change")
  if (
    id === "addedPrice" ||
    id === "price" ||
    id === "targetPrice" ||
    id === "stopPrice" ||
    id === "todayPct" ||
    id === "riseDays" ||
    id === "limitDays" ||
    id === "turnover" ||
    id === "volumeRatio" ||
    id === "amount"
  ) {
    return watchMetric(entry, quote ?? undefined, id)
  }
  return null
}

export function formatWatchCell(cell: WatchCell): string {
  if (cell.kind === "empty") return "--"
  if (cell.kind === "text" || cell.kind === "date") return cell.kind === "date" ? cell.iso : cell.text
  if (cell.digits === 0) return String(Math.trunc(cell.value))
  return cell.value.toFixed(cell.digits)
}

export function formatWatchCellLabel(id: WatchColumnId, cell: WatchCell): string {
  const text = formatWatchCell(cell)
  if (cell.kind !== "number" || text === "--") return text
  const unit = columnById(id).unit
  if (!unit || unit === "元") return text
  return `${text}${unit === "%" ? "%" : unit}`
}

export type BoundResult = { ok: true; value: number | null } | { ok: false }

export function parseBound(raw: string): BoundResult {
  const text = raw.trim()
  if (!text) return { ok: true, value: null }
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return { ok: false }
  const value = Number(text)
  return Number.isFinite(value) ? { ok: true, value } : { ok: false }
}

export type FilteredWatch = {
  items: WatchEntry[]
  errors: string[]
}

export function applyWatchQuery(
  items: WatchEntry[],
  quotes: Record<string, WatchQuote | undefined>,
  query: WatchQuery,
): FilteredWatch {
  const errors: string[] = []
  const activeRanges: Array<{ sortKey: WatchSortKey; min: number | null; max: number | null }> = []
  for (const column of WATCH_COLUMNS) {
    if (!column.range) continue
    const key = column.id as WatchRangeKey
    const range = query.ranges[key]
    if (!range) continue
    const min = parseBound(range.min)
    const max = parseBound(range.max)
    if (!min.ok || !max.ok) {
      errors.push(`${column.label}区间不是有效数字`)
      continue
    }
    if (min.value == null && max.value == null) continue
    if (min.value != null && max.value != null && min.value > max.value) {
      errors.push(`${column.label}下限大于上限`)
      continue
    }
    activeRanges.push({ sortKey: RANGE_SORT[key], min: min.value, max: max.value })
  }

  const keyword = query.keyword.trim().toLowerCase()
  const { market, industry } = query
  const group = (query.group ?? "").trim()
  const effectiveAlertFilter: WatchAlertFilter = query.alertFilter || (query.onlyAlerts ? "all" : "")
  const pnlFilter: WatchPnlFilter = query.pnlFilter || ""
  if (!keyword && !market && !industry && !group && !effectiveAlertFilter && !pnlFilter && activeRanges.length === 0) {
    return { items: [...items], errors }
  }

  const rows: WatchEntry[] = []
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    const quote = quotes[item.code]
    const itemGroup = (item.group || "").trim()
    if (group === "__ungrouped__") {
      if (itemGroup) continue
    } else if (group && itemGroup !== group) {
      continue
    }
    if (effectiveAlertFilter) {
      const st = watchAlertStatus(item, quote)
      if (effectiveAlertFilter === "all" && st == null) continue
      if (effectiveAlertFilter === "hit-target" && st !== "hit-target") continue
      if (effectiveAlertFilter === "hit-stop" && st !== "hit-stop") continue
    }
    if (pnlFilter) {
      const delta = changeSinceAdded(item.addedPrice, quote?.price)
      if (delta == null) continue
      if (pnlFilter === "profit" && delta <= 0) continue
      if (pnlFilter === "loss" && delta >= 0) continue
    }
    const marketLabel = market || keyword ? watchMarketLabel(item.code) : ""
    if (market && marketLabel !== market) continue
    const industryLabel = industry || keyword ? displayedIndustry(item, quote) : ""
    if (industry && industryLabel !== industry) continue
    if (keyword) {
      if (
        !item.code.toLowerCase().includes(keyword) &&
        !item.name.toLowerCase().includes(keyword) &&
        !industryLabel.toLowerCase().includes(keyword) &&
        !itemGroup.toLowerCase().includes(keyword) &&
        !item.reason.toLowerCase().includes(keyword) &&
        !marketLabel.toLowerCase().includes(keyword)
      ) {
        continue
      }
    }
    let matched = true
    for (let r = 0; r < activeRanges.length; r += 1) {
      const rule = activeRanges[r]
      const value = watchMetric(item, quote, rule.sortKey)
      if (value == null || (rule.min != null && value < rule.min) || (rule.max != null && value > rule.max)) {
        matched = false
        break
      }
    }
    if (matched) rows.push(item)
  }
  return { items: rows, errors }
}

export function watchMarketOptions(items: WatchEntry[]): string[] {
  return unique(items.map((item) => watchMarketLabel(item.code)).filter(Boolean))
}

export function watchGroupOptions(items: WatchEntry[]): string[] {
  return unique(items.map((item) => (item.group || "").trim()).filter(Boolean))
}

export function watchIndustryOptions(
  items: WatchEntry[],
  quotes: Record<string, WatchQuote | undefined>,
): string[] {
  return unique(items.map((item) => displayedIndustry(item, quotes[item.code])).filter(Boolean))
}

const viewZhCollator = new Intl.Collator("zh-CN")

function unique(values: string[]): string[] {
  return [...new Set(values)].sort((left, right) => viewZhCollator.compare(left, right))
}

export function watchExportFilename(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `gp-ladder_watch_${stamp}.xlsx`
}
