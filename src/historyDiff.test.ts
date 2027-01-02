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

  it("ignores full-market zero-day rows when computing promoted/entrants/dropped", () => {
    const prev: StockRow[] = [
      row("000001", "连涨晋级", 2, "算力", "3.00%"),
      row("000002", "今日回调掉队", 2, "半导体", "2.50%"),
      row("000003", "昨日回调今起", 0, "算力", "-1.20%"),
      row("000004", "持续弱势", 0, "银行", "-0.80%"),
    ]
    const curr: StockRow[] = [
      row("000001", "连涨晋级", 3, "算力", "2.20%"),
      row("000002", "今日回调掉队", 0, "半导体", "-1.50%"),
      row("000003", "昨日回调今起", 1, "算力", "4.10%"),
      row("000004", "持续弱势", 0, "银行", "-0.50%"),
    ]
    const diff = computeHistoryDiff(curr, prev, "2026-12-28", "2026-12-25")
    expect(diff.prevTotal).toBe(2)
    expect(diff.currTotal).toBe(2)
    expect(diff.promoted.map((x) => `${x.code}:${x.prevDays}->${x.currDays}`)).toEqual(["000001:2->3"])
    expect(diff.entrants.map((x) => x.code)).toEqual(["000003"])
    expect(diff.dropped.map((x) => `${x.code}:${x.prevDays}`)).toEqual(["000002:2"])
    expect(diff.promotionRate).toBeCloseTo(50, 2)
    expect(diff.risingSectors[0]).toEqual({ industry: "算力", prevCount: 1, currCount: 2, delta: 1 })
    expect(diff.coolingSectors[0]).toEqual({ industry: "半导体", prevCount: 1, currCount: 0, delta: -1 })
  })

  it("retains reset/non-promoted stocks in entrants so currTotal stays accounted for", () => {
    const prev: StockRow[] = [row("000001", "重置甲", 3, "算力", "10.00%")]
    const curr: StockRow[] = [row("000001", "重置甲", 1, "算力", "10.00%")]
    const diff = computeHistoryDiff(curr, prev, "2026-12-28", "2026-12-23")
    expect(diff.currTotal).toBe(1)
    expect(diff.promoted).toHaveLength(0)
    expect(diff.entrants).toHaveLength(1)
    expect(diff.entrants[0]).toMatchObject({ code: "000001", prevDays: 3, currDays: 1 })
  })
})
