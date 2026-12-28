import { describe, expect, it } from "vitest"
import { computeHistoryDiff } from "./historyDiff"
import type { StockRow } from "./types"

function row(code: string, name: string, days: number, industry: string, pct: string): StockRow {
  return {
    股票代码: code,
    股票简称: name,
    连涨天数: String(days),
    所属行业: industry,
    今日涨跌幅: pct,
    现价: "12.50",
  }
}

describe("computeHistoryDiff", () => {
  it("classifies promoted, entrants, dropped and sector deltas accurately", () => {
    const prev: StockRow[] = [
      row("000001", "龙头甲", 2, "算力", "10.00%"),
      row("000002", "断板乙", 3, "半导体", "10.02%"),
      row("000003", "退潮丙", 1, "半导体", "9.98%"),
    ]
    const curr: StockRow[] = [
      row("000001", "龙头甲", 3, "算力", "10.01%"),
      row("000004", "新进丁", 1, "算力", "9.99%"),
      row("000005", "新进戊", 1, "机器人", "5.20%"),
    ]

    const diff = computeHistoryDiff(curr, prev, "2026-12-28", "2026-12-25")
    expect(diff.promoted.map((x) => `${x.code}:${x.prevDays}->${x.currDays}`)).toEqual(["000001:2->3"])
    expect(diff.entrants.map((x) => x.code)).toEqual(["000004", "000005"])
    expect(diff.dropped.map((x) => `${x.code}:${x.prevDays}`)).toEqual(["000002:3", "000003:1"])
    expect(diff.promotionRate).toBeCloseTo(33.333, 2)
    expect(diff.risingSectors[0]).toEqual({ industry: "算力", prevCount: 1, currCount: 2, delta: 1 })
    expect(diff.coolingSectors[0]).toEqual({ industry: "半导体", prevCount: 2, currCount: 0, delta: -2 })
  })

  it("handles empty previous snapshot safely", () => {
    const diff = computeHistoryDiff([row("600519", "茅台", 2, "白酒", "2.1%")], [], "2026-12-28", "2026-12-25")
    expect(diff.promotionRate).toBe(0)
    expect(diff.promoted).toHaveLength(0)
    expect(diff.entrants).toHaveLength(1)
    expect(diff.dropped).toHaveLength(0)
  })
})
