import { describe, expect, it } from "vitest"
import { computeSectorHeat } from "./sectorHeat"
import { DEFAULT_HIGHLIGHT, type StockRow } from "./types"

function row(patch: Partial<StockRow>): StockRow {
  return {
    股票代码: "000001",
    股票简称: "样例",
    所属行业: "半导体",
    连涨天数: "3",
    连续涨跌幅: "18.5%",
    今日涨跌幅: "6.2%",
    平均涨幅_天: "6.17%",
    "平均涨幅/天": "6.17%",
    今日换手率: "4.0%",
    散户指数: "-2.5%",
    ...patch,
  }
}

describe("computeSectorHeat", () => {
  it("aggregates counts, highlights, leader, and retail outflow ratio in one pass", () => {
    const rows: StockRow[] = [
      row({ 股票代码: "600001", 股票简称: "芯片甲", 所属行业: "半导体", 连涨天数: "5", 连续涨跌幅: "45%", 今日涨跌幅: "10%", 散户指数: "-6%", 今日换手率: "3%", "平均涨幅/天": "9%" }),
      row({ 股票代码: "600002", 股票简称: "芯片乙", 所属行业: "半导体", 连涨天数: "2", 连续涨跌幅: "12%", 今日涨跌幅: "4%", 散户指数: "2%", 今日换手率: "8%", "平均涨幅/天": "6%" }),
      row({ 股票代码: "000010", 股票简称: "银行甲", 所属行业: "银行", 连涨天数: "3", 连续涨跌幅: "8%", 今日涨跌幅: "1%", 散户指数: "-1%", 今日换手率: "1%", "平均涨幅/天": "2.5%" }),
      row({ 股票代码: "000011", 股票简称: "无行业", 所属行业: "", 连涨天数: "1", 连续涨跌幅: "2%", 今日涨跌幅: "2%", 散户指数: "" }),
    ]

    const byHeat = computeSectorHeat(rows, DEFAULT_HIGHLIGHT, "heat")
    expect(byHeat.map((s) => s.name)).toEqual(["半导体", "银行", "未知"])
    const semi = byHeat[0]
    expect(semi.count).toBe(2)
    expect(semi.maxDays).toBe(5)
    expect(semi.leaderCode).toBe("600001")
    expect(semi.leaderName).toBe("芯片甲")
    expect(semi.highlightCount).toBe(1)
    expect(semi.retailOutRatio).toBeCloseTo(0.5)
    expect(semi.avgTodayPct).toBeCloseTo(7)

    const byRetail = computeSectorHeat(rows, DEFAULT_HIGHLIGHT, "retailOutRatio")
    expect(byRetail[0].name).toBe("银行")
    expect(byRetail[0].retailOutRatio).toBe(1)
  })

  it("handles empty rows and missing todayPct cleanly", () => {
    expect(computeSectorHeat([], DEFAULT_HIGHLIGHT)).toEqual([])
    const res = computeSectorHeat(
      [
        row({ 所属行业: "A", 今日涨跌幅: "" }),
        row({ 所属行业: "B", 今日涨跌幅: "5%" }),
      ],
      DEFAULT_HIGHLIGHT,
      "avgTodayPct",
    )
    expect(res[0].name).toBe("B")
    expect(res[1].avgTodayPct).toBeNull()
  })
})
