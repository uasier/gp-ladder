import { getTodayPct, normalizeNumber, normalizeStockCode } from "./stock"
import type { StockRow } from "./types"

function rowDays(row: StockRow): number {
  const n = normalizeNumber(row["连板天数"] || row["连涨天数"])
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

export type DiffStockItem = {
  code: string
  name: string
  industry: string
  prevDays: number
  currDays: number
  changePct: number | null
  price: string
}

export type SectorDeltaItem = {
  industry: string
  prevCount: number
  currCount: number
  delta: number
}

export type HistoryDiff = {
  currentDate: string
  prevDate: string
  prevTotal: number
  currTotal: number
  promoted: DiffStockItem[]
  entrants: DiffStockItem[]
  dropped: DiffStockItem[]
  promotionRate: number
  risingSectors: SectorDeltaItem[]
  coolingSectors: SectorDeltaItem[]
}

function rowCode(row: StockRow): string {
  return normalizeStockCode(row["股票代码"])
}

function rowIndustry(row: StockRow): string {
  const raw = (row["所属行业"] || "").trim()
  return raw || "未分类"
}

export function computeHistoryDiff(
  currentRows: StockRow[],
  prevRows: StockRow[],
  currentDate: string,
  prevDate: string,
): HistoryDiff {
  const prevByCode = new Map<string, StockRow>()
  const prevSectorCount = new Map<string, number>()
  for (const row of prevRows) {
    // 全市场快照含当日平盘/回调股（连涨天数=0），晋级/新进/掉队仅统计活跃连涨或连板股。
    if (rowDays(row) <= 0) continue
    const code = rowCode(row)
    if (!code) continue
    prevByCode.set(code, row)
    const ind = rowIndustry(row)
    prevSectorCount.set(ind, (prevSectorCount.get(ind) || 0) + 1)
  }

  const currByCode = new Map<string, StockRow>()
  const currSectorCount = new Map<string, number>()
  const promoted: DiffStockItem[] = []
  const entrants: DiffStockItem[] = []

  for (const row of currentRows) {
    const currDays = rowDays(row)
    if (currDays <= 0) continue
    const code = rowCode(row)
    if (!code) continue
    currByCode.set(code, row)
    const ind = rowIndustry(row)
    currSectorCount.set(ind, (currSectorCount.get(ind) || 0) + 1)
    const changePct = getTodayPct(row)
    const name = (row["股票简称"] || code).trim()
    const price = (row["现价"] || row["收盘价(元)"] || "").trim()

    const prev = prevByCode.get(code)
    if (prev) {
      const prevDays = rowDays(prev)
      if (currDays > prevDays) {
        promoted.push({
          code,
          name,
          industry: ind,
          prevDays,
          currDays,
          changePct,
          price,
        })
      } else {
        // 非相邻交易日或连板校准后连涨天数回落/重置，仍归入新进/重启序列避免计数凭空丢失
        entrants.push({
          code,
          name,
          industry: ind,
          prevDays,
          currDays,
          changePct,
          price,
        })
      }
    } else {
      entrants.push({
        code,
        name,
        industry: ind,
        prevDays: 0,
        currDays,
        changePct,
        price,
      })
    }
  }

  const dropped: DiffStockItem[] = []
  for (const [code, prev] of prevByCode.entries()) {
    if (currByCode.has(code)) continue
    dropped.push({
      code,
      name: (prev["股票简称"] || code).trim(),
      industry: rowIndustry(prev),
      prevDays: rowDays(prev),
      currDays: 0,
      changePct: getTodayPct(prev),
      price: (prev["现价"] || prev["收盘价(元)"] || "").trim(),
    })
  }

  const byDaysDesc = (a: DiffStockItem, b: DiffStockItem) =>
    (b.currDays || b.prevDays) - (a.currDays || a.prevDays) ||
    (b.changePct ?? -999) - (a.changePct ?? -999) ||
    a.code.localeCompare(b.code)

  promoted.sort(byDaysDesc)
  entrants.sort(byDaysDesc)
  dropped.sort(byDaysDesc)

  const allIndustries = new Set<string>([...prevSectorCount.keys(), ...currSectorCount.keys()])
  const deltas: SectorDeltaItem[] = []
  for (const industry of allIndustries) {
    if (industry === "未分类") continue
    const prevCount = prevSectorCount.get(industry) || 0
    const currCount = currSectorCount.get(industry) || 0
    const delta = currCount - prevCount
    if (delta !== 0) {
      deltas.push({ industry, prevCount, currCount, delta })
    }
  }
  const risingSectors = deltas
    .filter((d) => d.delta > 0)
    .sort((a, b) => b.delta - a.delta || b.currCount - a.currCount)
    .slice(0, 4)
  const coolingSectors = deltas
    .filter((d) => d.delta < 0)
    .sort((a, b) => a.delta - b.delta || b.prevCount - a.prevCount)
    .slice(0, 3)

  const promotionRate = prevByCode.size > 0 ? (promoted.length / prevByCode.size) * 100 : 0

  return {
    currentDate,
    prevDate,
    prevTotal: prevByCode.size,
    currTotal: currByCode.size,
    promoted,
    entrants,
    dropped,
    promotionRate,
    risingSectors,
    coolingSectors,
  }
}
