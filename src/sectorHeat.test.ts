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

  it("focuses on rising stocks when full-market snapshot mixes zero-day and positive-day rows", () => {
    const rows: StockRow[] = [
      row({ 股票代码: "000001", 股票简称: "芯片甲", 所属行业: "半导体", 连涨天数: "3", 连续涨跌幅: "15%", 今日涨跌幅: "5%" }),
      // 机械行业虽有 3 只上市股但当日全部下跌（连涨天数=0），不应把机械顶上热度榜
      row({ 股票代码: "000002", 股票简称: "机械甲", 所属行业: "机械", 连涨天数: "0", 连续涨跌幅: "-2%", 今日涨跌幅: "-2%", "平均涨幅/天": "-2%" }),
      row({ 股票代码: "000003", 股票简称: "机械乙", 所属行业: "机械", 连涨天数: "0", 连续涨跌幅: "-1%", 今日涨跌幅: "-1%", "平均涨幅/天": "-1%" }),
      row({ 股票代码: "000004", 股票简称: "机械丙", 所属行业: "机械", 连涨天数: "0", 连续涨跌幅: "-3%", 今日涨跌幅: "-3%", "平均涨幅/天": "-3%" }),
    ]
    const sectors = computeSectorHeat(rows, DEFAULT_HIGHLIGHT, "heat")
    expect(sectors.map((s) => s.name)).toEqual(["半导体"])
    expect(sectors[0].count).toBe(1)

    // 策略透视模式（onlyRisingWhenMixed=false）应保留全部命中的回调标的（连涨天数=0）
    const strategySectors = computeSectorHeat(rows, DEFAULT_HIGHLIGHT, "heat", false)
    expect(strategySectors.map((s) => s.name).sort()).toEqual(["半导体", "机械"])
    expect(strategySectors.find((s) => s.name === "机械")?.count).toBe(3)
  })

  it("pushes sectors without retail data below genuine 0% retailOutRatio sectors", () => {
    const rows: StockRow[] = [
      row({ 股票代码: "000001", 所属行业: "无资金数据", 散户指数: "" }),
      row({ 股票代码: "000002", 所属行业: "零净流出", 散户指数: "3.5%" }),
      row({ 股票代码: "000003", 所属行业: "强净流出", 散户指数: "-4.2%" }),
    ]
    const sorted = computeSectorHeat(rows, DEFAULT_HIGHLIGHT, "retailOutRatio")
    expect(sorted.map((s) => s.name)).toEqual(["强净流出", "零净流出", "无资金数据"])
  })

  it("breaks zero-day leader ties using todayPct and exposes leaderTodayPct", () => {
    const rows: StockRow[] = [
      row({ 股票代码: "000001", 股票简称: "平盘甲", 所属行业: "软件", 连涨天数: "0", 连续涨跌幅: "0%", 今日涨跌幅: "-1.2%" }),
      row({ 股票代码: "000002", 股票简称: "领涨乙", 所属行业: "软件", 连涨天数: "0", 连续涨跌幅: "0%", 今日涨跌幅: "+4.8%" }),
    ]
    const sectors = computeSectorHeat(rows, DEFAULT_HIGHLIGHT, "heat", false)
    expect(sectors[0].leaderCode).toBe("000002")
    expect(sectors[0].leaderTodayPct).toBeCloseTo(4.8)
  })
})
