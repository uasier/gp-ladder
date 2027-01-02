import type { StockRow } from "./types"
import type { WatchAlertStatus, WatchEntry, WatchQuote } from "./watchlist"

export function watchAlertStatus(entry: WatchEntry, quote?: WatchQuote | null): WatchAlertStatus {
  const price = quote?.price
  if (price == null || !Number.isFinite(price) || price <= 0) return null
  if (entry.targetPrice != null && Number.isFinite(entry.targetPrice) && entry.targetPrice > 0 && price >= entry.targetPrice) {
    return "hit-target"
  }
  if (entry.stopPrice != null && Number.isFinite(entry.stopPrice) && entry.stopPrice > 0 && price <= entry.stopPrice) {
    return "hit-stop"
  }
  return null
}

export function countWatchAlerts(
  items: WatchEntry[],
  quotes: Record<string, WatchQuote | undefined>,
): { total: number; target: number; stop: number } {
  let target = 0
  let stop = 0
  for (let i = 0; i < items.length; i += 1) {
    const status = watchAlertStatus(items[i], quotes[items[i].code])
    if (status === "hit-target") target += 1
    else if (status === "hit-stop") stop += 1
  }
  return { total: target + stop, target, stop }
}

export function newestQuoteAt(quotes: Iterable<WatchQuote>): string | null {
  let best: string | null = null
  for (const quote of quotes) {
    const value = quote.quoteAt.trim()
    if (!value) continue
    if (best == null || value > best) best = value
  }
  return best
}

export function formatAmount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ""
  if (Math.abs(value) >= 1e8) return `${(value / 1e8).toFixed(2)}亿`
  return `${(value / 1e4).toFixed(2)}万`
}

function metricText(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return ""
  return value.toFixed(digits)
}

function percentText(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return ""
  return `${value.toFixed(2)}%`
}

function bodyPct(quote?: WatchQuote | null): number | null {
  if (
    quote?.price == null ||
    quote.open == null ||
    !Number.isFinite(quote.price) ||
    !Number.isFinite(quote.open)
  ) {
    return null
  }
  const denom =
    quote.prevClose != null && Number.isFinite(quote.prevClose) && quote.prevClose > 0
      ? quote.prevClose
      : quote.open
  if (!Number.isFinite(denom) || denom <= 0) return null
  return ((quote.price - quote.open) / denom) * 100
}

function openPct(quote?: WatchQuote | null): number | null {
  if (
    quote?.open == null ||
    quote.prevClose == null ||
    !Number.isFinite(quote.open) ||
    !Number.isFinite(quote.prevClose) ||
    quote.prevClose <= 0
  ) {
    return null
  }
  return ((quote.open - quote.prevClose) / quote.prevClose) * 100
}

export function watchEntryToRow(entry: WatchEntry, quote?: WatchQuote | null): StockRow {
  const limitDays = quote?.limitDays ?? 0
  const useLimit = limitDays > 0
  return {
    股票代码: entry.code,
    股票简称: quote?.name || entry.name,
    所属行业: quote?.industry || entry.industry,
    现价: metricText(quote?.price),
    今日涨跌幅: percentText(quote?.changePct),
    行情时间: quote?.quoteAt || "",
    今开: metricText(quote?.open),
    今高: metricText(quote?.high),
    今低: metricText(quote?.low),
    今日换手率: percentText(quote?.turnover),
    量比: metricText(quote?.volumeRatio),
    成交额: formatAmount(quote?.amount),
    市盈率: metricText(quote?.pe),
    散户指数: percentText(quote?.retailPct),
    散户净额: formatAmount(quote?.retailAmount),
    实体涨幅: percentText(bodyPct(quote)),
    今开涨幅: percentText(openPct(quote)),
    连涨天数: quote?.riseDays == null ? "" : String(quote.riseDays),
    连板天数: useLimit ? String(limitDays) : "",
    连续涨跌幅: percentText(useLimit ? quote?.limitPct : quote?.risePct),
    累计换手率: percentText(useLimit ? quote?.limitTurnover : quote?.riseTurnover),
    涨停统计: quote?.limitStat || "",
  }
}

export type TriggeredWatchAlert = {
  code: string
  name: string
  status: "hit-target" | "hit-stop"
  price: number
  threshold: number
}

/** 识别首次触发目标价/止损价的自选标的，并维护已提示集合以避免重复刷屏。 */
export function detectNewWatchAlerts(
  watchlist: WatchEntry[],
  quotes: Record<string, WatchQuote | undefined>,
  notified: Set<string>,
): TriggeredWatchAlert[] {
  const fresh: TriggeredWatchAlert[] = []
  const activeKeys = new Set<string>()
  for (const entry of watchlist) {
    const quote = quotes[entry.code]
    const status = watchAlertStatus(entry, quote)
    if (!status || quote?.price == null) continue
    const key = `${entry.code}:${status}`
    activeKeys.add(key)
    if (!notified.has(key)) {
      notified.add(key)
      fresh.push({
        code: entry.code,
        name: entry.name || quote.name || entry.code,
        status,
        price: quote.price,
        threshold: status === "hit-target" ? (entry.targetPrice ?? quote.price) : (entry.stopPrice ?? quote.price),
      })
    }
  }
  for (const existing of [...notified]) {
    if (!activeKeys.has(existing)) {
      notified.delete(existing)
    }
  }
  return fresh
}

export function formatAlertToastMessage(alerts: TriggeredWatchAlert[]): string {
  if (alerts.length === 0) return ""
  if (alerts.length === 1) {
    const a = alerts[0]
    const kind = a.status === "hit-target" ? "目标价" : "止损价"
    return `到价提醒：${a.name}(${a.code}) 已触及${kind} ¥${a.threshold.toFixed(2)}（现价 ¥${a.price.toFixed(2)}）`
  }
  const first = alerts[0]
  return `到价提醒：${first.name} 等 ${alerts.length} 只自选已触及目标/止损价，请前往自选池查看`
}
