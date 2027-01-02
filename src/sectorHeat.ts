import {
  getRetailIndex,
  getTodayPct,
  normalizeNumber,
  parseMetricNumber,
  shouldHighlight,
} from "./stock"
import type { HighlightRule, StockRow } from "./types"

export type SectorSortKey =
  | "heat"
  | "count"
  | "maxDays"
  | "avgTodayPct"
  | "highlightCount"
  | "retailOutRatio"

export type SectorHeatRow = {
  name: string
  count: number
  highlightCount: number
  highlightRatio: number
  maxDays: number
  leaderName: string
  leaderCode: string
  leaderDays: number
  leaderPct: number
  leaderTodayPct: number | null
  avgPct: number
  avgTodayPct: number | null
  retailOutCount: number
  retailValidCount: number
  retailOutRatio: number
  heatScore: number
}

type SectorAcc = {
  name: string
  count: number
  highlightCount: number
  maxDays: number
  leaderName: string
  leaderCode: string
  leaderDays: number
  leaderPct: number
  leaderTodayPct: number | null
  pctSum: number
  pctValid: number
  todaySum: number
  todayValid: number
  retailOutCount: number
  retailValidCount: number
}

/** 单遍聚合各行业板块热度、最高梯队、精选数与散户净流出占比。 */
export function computeSectorHeat(
  rows: StockRow[],
  rule: HighlightRule,
  sortBy: SectorSortKey = "heat",
  onlyRisingWhenMixed = true,
): SectorHeatRow[] {
  if (rows.length === 0) return []
  // 全市场快照同时含连涨(>0)与平/回调(0)标的时，热度聚焦于当日上涨/连涨标的，避免按行业总家数失真；
  // 策略命中结果集已由策略规则筛出（含温和回调买点），则保留全部命中标的。
  let onlyRising = false
  if (onlyRisingWhenMixed) {
    let hasPositive = false
    let hasZero = false
    for (let i = 0; i < rows.length; i += 1) {
      const d = Number(rows[i]["连涨天数"]) || 0
      if (d > 0) hasPositive = true
      else hasZero = true
      if (hasPositive && hasZero) break
    }
    onlyRising = hasPositive && hasZero
  }
  const map = new Map<string, SectorAcc>()

  for (let i = 0; i < rows.length; i += 1) {
    const item = rows[i]
    const days = Number(item["连涨天数"]) || 0
    if (onlyRising && days <= 0) continue
    const name = (item["所属行业"] || "").trim() || "未知"
    const pct = parseMetricNumber(item["连续涨跌幅"])
    const pctNum = pct ?? normalizeNumber(item["连续涨跌幅"])
    const todayPct = getTodayPct(item)
    const retail = getRetailIndex(item)
    const hl = shouldHighlight(item, rule)

    let acc = map.get(name)
    if (!acc) {
      acc = {
        name,
        count: 0,
        highlightCount: 0,
        maxDays: 0,
        leaderName: "",
        leaderCode: "",
        leaderDays: -1,
        leaderPct: -Infinity,
        leaderTodayPct: null,
        pctSum: 0,
        pctValid: 0,
        todaySum: 0,
        todayValid: 0,
        retailOutCount: 0,
        retailValidCount: 0,
      }
      map.set(name, acc)
    }

    acc.count += 1
    if (hl) acc.highlightCount += 1
    if (days > acc.maxDays) acc.maxDays = days
    const leaderScore = days === 0 && todayPct !== null ? todayPct : pctNum
    const prevLeaderScore =
      acc.leaderDays === 0 && acc.leaderTodayPct !== null ? acc.leaderTodayPct : acc.leaderPct
    if (days > acc.leaderDays || (days === acc.leaderDays && leaderScore > prevLeaderScore)) {
      acc.leaderDays = days
      acc.leaderPct = pctNum
      acc.leaderTodayPct = todayPct
      acc.leaderName = (item["股票简称"] || "").trim() || item["股票代码"] || ""
      acc.leaderCode = item["股票代码"] || ""
    }
    if (pct !== null) {
      acc.pctSum += pct
      acc.pctValid += 1
    }
    if (todayPct !== null) {
      acc.todaySum += todayPct
      acc.todayValid += 1
    }
    if (retail !== null) {
      acc.retailValidCount += 1
      if (retail < 0) acc.retailOutCount += 1
    }
  }

  const out: SectorHeatRow[] = []
  for (const acc of map.values()) {
    const avgPct = acc.pctValid > 0 ? acc.pctSum / acc.pctValid : 0
    const avgTodayPct = acc.todayValid > 0 ? acc.todaySum / acc.todayValid : null
    const highlightRatio = acc.count > 0 ? acc.highlightCount / acc.count : 0
    const retailOutRatio = acc.retailValidCount > 0 ? acc.retailOutCount / acc.retailValidCount : 0
    const heatScore =
      acc.count * 3 +
      acc.highlightCount * 5 +
      acc.maxDays * 4 +
      Math.max(0, avgTodayPct ?? 0) * 2 +
      retailOutRatio * 6
    out.push({
      name: acc.name,
      count: acc.count,
      highlightCount: acc.highlightCount,
      highlightRatio,
      maxDays: acc.maxDays,
      leaderName: acc.leaderName,
      leaderCode: acc.leaderCode,
      leaderDays: acc.leaderDays,
      leaderPct: Number.isFinite(acc.leaderPct) ? acc.leaderPct : 0,
      leaderTodayPct: acc.leaderTodayPct,
      avgPct,
      avgTodayPct,
      retailOutCount: acc.retailOutCount,
      retailValidCount: acc.retailValidCount,
      retailOutRatio,
      heatScore,
    })
  }

  out.sort((a, b) => {
    const primary = compareSector(a, b, sortBy)
    if (primary !== 0) return primary
    if (b.count !== a.count) return b.count - a.count
    return b.maxDays - a.maxDays
  })
  return out
}

function compareSector(a: SectorHeatRow, b: SectorHeatRow, key: SectorSortKey): number {
  if (key === "count") return b.count - a.count
  if (key === "maxDays") return b.maxDays - a.maxDays
  if (key === "highlightCount") return b.highlightCount - a.highlightCount
  if (key === "retailOutRatio") {
    const aMissing = a.retailValidCount === 0
    const bMissing = b.retailValidCount === 0
    if (aMissing && bMissing) return 0
    if (aMissing) return 1
    if (bMissing) return -1
    return b.retailOutRatio - a.retailOutRatio
  }
  if (key === "avgTodayPct") {
    const av = a.avgTodayPct
    const bv = b.avgTodayPct
    if (av === null && bv === null) return 0
    if (av === null) return 1
    if (bv === null) return -1
    return bv - av
  }
  return b.heatScore - a.heatScore
}
