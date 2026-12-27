import { describe, expect, it } from "vitest"
import type { StockRow } from "./types"
import {
  applyReasonPreset,
  blankDraft,
  changeSinceAdded,
  countWatchAlerts,
  draftFromStock,
  draftToInput,
  entryToDraft,
  filterWatchEntries,
  formatAmount,
  formatSignedPct,
  isValidDate,
  isWatchCode,
  parseBatchWatchCodes,
  parsePriceInput,
  parseWatchSort,
  sortWatchEntries,
  sourceLabel,
  validateWatchDraft,
  watchAlertStatus,
  watchEntryToRow,
  type WatchEntry,
  type WatchQuote,
} from "./watchlist"

const today = "2026-10-20"

function entry(patch: Partial<WatchEntry> = {}): WatchEntry {
  return {
    code: "600519",
    name: "贵州茅台",
    industry: "白酒",
    addedDate: "2026-10-01",
    addedPrice: 1500,
    reason: "趋势跟随",
    source: "lxsz",
    createdAt: "2026-10-01T09:30:00.000+08:00",
    updatedAt: "2026-10-01T09:30:00.000+08:00",
    ...patch,
  }
}

function draft(patch: Partial<ReturnType<typeof blankDraft>> = {}) {
  return { ...blankDraft(today), code: "600519", name: "贵州茅台", addedPrice: "1688.50", reason: "趋势跟随", addedDate: "2026-10-18", ...patch }
}

describe("watchlist validation", () => {
  it("accepts a complete draft and keeps the recorded price", () => {
    expect(validateWatchDraft(draft(), today)).toBeNull()
    expect(draftToInput(draft())).toMatchObject({
      code: "600519",
      addedDate: "2026-10-18",
      addedPrice: 1688.5,
      reason: "趋势跟随",
    })
  })

  it("rejects unsupported codes, future dates, missing reason and bad prices", () => {
    expect(validateWatchDraft(draft({ code: "12" }), today)).toBe("股票代码需为 6 位数字")
    expect(validateWatchDraft(draft({ code: "111111" }), today)).toBe("暂不支持该股票代码")
    expect(validateWatchDraft(draft({ addedDate: "2026-02-31" }), today)).toBe("自选日期无效")
    expect(validateWatchDraft(draft({ addedDate: "2026-10-21" }), today)).toBe("自选日期不能晚于今天")
    expect(validateWatchDraft(draft({ addedPrice: "" }), today)).toBe("请填写自选价格")
    expect(validateWatchDraft(draft({ addedPrice: "0" }), today)).toMatch(/自选价格/)
    expect(validateWatchDraft(draft({ reason: "  " }), today)).toBe("请填写自选原因")
    expect(isWatchCode("920001")).toBe(true)
    expect(isWatchCode("688001")).toBe(true)
    expect(isValidDate("2024-02-29")).toBe(true)
    expect(parsePriceInput("10.25")).toBe(10.25)
    expect(parsePriceInput("10.123456")).toBeNull()
  })

  it("builds a draft from the current board row without inventing a price", () => {
    const row: StockRow = { 股票代码: "000001", 股票简称: "平安银行", 所属行业: "银行", 现价: "10.20" }
    expect(draftFromStock(row, "zt", today)).toMatchObject({
      code: "000001",
      name: "平安银行",
      industry: "银行",
      addedDate: today,
      addedPrice: "10.20",
      source: "zt",
      reason: "",
    })
    expect(draftFromStock({ 股票代码: "300001", 股票简称: "特锐德" }, "jjzt", today).addedPrice).toBe("")
  })

  it("appends a reason preset once and preserves an existing entry when editing", () => {
    expect(applyReasonPreset("", "连板观察")).toBe("连板观察")
    expect(applyReasonPreset("趋势跟随", "连板观察")).toBe("趋势跟随、连板观察")
    expect(applyReasonPreset("趋势跟随、连板观察", "连板观察")).toBe("趋势跟随、连板观察")
    expect(entryToDraft(entry()).source).toBe("lxsz")
    expect(sourceLabel("manual")).toBe("手动添加")
  })
})

describe("watchlist sorting", () => {
  const items = [
    entry({ code: "000001", name: "平安银行", addedDate: "2026-10-02", addedPrice: 10, reason: "低吸", createdAt: "2026-10-02T10:00:00.000+08:00" }),
    entry(),
    entry({ code: "300750", name: "宁德时代", addedDate: "2026-10-03", addedPrice: 200, reason: "龙头", createdAt: "2026-10-03T10:00:00.000+08:00" }),
  ]
  const quotes: Record<string, WatchQuote> = {
    "600519": { code: "600519", name: "贵州茅台", price: 1650, changePct: 1.2, quoteAt: "2026-10-20 14:00:00" },
    "000001": { code: "000001", name: "平安银行", price: 9, changePct: -0.5, quoteAt: "2026-10-20 14:00:00" },
  }

  it("sorts by added date and keeps missing live quotes last", () => {
    expect(sortWatchEntries(items, quotes, "addedDate", "desc").map((item) => item.code)).toEqual([
      "300750",
      "000001",
      "600519",
    ])
    expect(sortWatchEntries(items, quotes, "change", "desc").map((item) => item.code)[2]).toBe("300750")
    expect(changeSinceAdded(1500, 1650)).toBeCloseTo(10)
    expect(changeSinceAdded(10, null)).toBeNull()
    expect(formatSignedPct(-1.2)).toBe("-1.20%")
    expect(formatSignedPct(0)).toBe("0.00%")
  })

  it("sorts prices numerically and keeps missing values after zero", () => {
    const priced = [
      entry({ code: "000010", name: "十元", addedPrice: 10 }),
      entry({ code: "000002", name: "两元", addedPrice: 2 }),
      entry({ code: "000100", name: "百元", addedPrice: 100 }),
    ]
    const live: Record<string, WatchQuote> = {
      "000010": { code: "000010", name: "十元", price: 10, changePct: 1, quoteAt: "2026-10-20 14:00:00" },
      "000002": { code: "000002", name: "两元", price: 0, changePct: 0, quoteAt: "2026-10-20 14:00:00" },
    }
    expect(sortWatchEntries(priced, live, "price", "asc").map((item) => item.code)).toEqual(["000002", "000010", "000100"])
    expect(sortWatchEntries(priced, live, "price", "desc").map((item) => item.code)).toEqual(["000010", "000002", "000100"])
    expect(sortWatchEntries(priced, live, "code", "asc").map((item) => item.code)).toEqual(["000002", "000010", "000100"])
  })

  it("filters by reason and parses the sort control", () => {
    expect(filterWatchEntries(items, "龙头").map((item) => item.code)).toEqual(["300750"])
    expect(filterWatchEntries(items, "000001")).toHaveLength(1)
    expect(parseWatchSort("todayPct:asc")).toEqual({ key: "todayPct", dir: "asc" })
    expect(parseWatchSort("nope")).toEqual({ key: "addedDate", dir: "desc" })
  })
})

describe("watchlist quote details", () => {
  it("fills the drawer row from live quote and local streak", () => {
    const row = watchEntryToRow(entry(), {
      code: "600519",
      name: "贵州茅台",
      price: 1700,
      changePct: 1.2,
      quoteAt: "2026-10-20 14:00:00",
      open: 1680,
      high: 1710,
      low: 1675,
      prevClose: 1680,
      turnover: 0.8,
      volumeRatio: 1.25,
      amount: 2.5e8,
      pe: 28.5,
      retailPct: -1.2,
      retailAmount: -3e6,
      riseDays: 3,
      risePct: 8.4,
      riseTurnover: 2.4,
      limitDays: 0,
      limitStat: "8天2板",
    })
    expect(row["今开"]).toBe("1680.00")
    expect(row["今日换手率"]).toBe("0.80%")
    expect(row["量比"]).toBe("1.25")
    expect(row["成交额"]).toBe("2.50亿")
    expect(row["连涨天数"]).toBe("3")
    expect(row["连续涨跌幅"]).toBe("8.40%")
    expect(row["涨停统计"]).toBe("8天2板")
    expect(row["连板天数"]).toBe("")
    expect(formatAmount(1.5e4)).toBe("1.50万")
  })

  it("preserves 4-decimal addedPrice in entryToDraft and leaves 现价 blank when live quote is missing", () => {
    const subYuan = entry({ code: "510300", addedPrice: 1.2345 })
    expect(entryToDraft(subYuan).addedPrice).toBe("1.2345")
    const noQuoteRow = watchEntryToRow(subYuan, null)
    expect(noQuoteRow["现价"]).toBe("")
  })

  it("validates target/stop price alerts, evaluates alert triggers, and parses batch codes", () => {
    expect(validateWatchDraft(draft({ targetPrice: "1800", stopPrice: "1600", group: "核心龙头" }), today)).toBeNull()
    expect(validateWatchDraft(draft({ targetPrice: "1600", stopPrice: "1600" }), today)).toBe("止损价需低于目标价")
    expect(validateWatchDraft(draft({ targetPrice: "abc" }), today)).toMatch(/目标价/)
    expect(draftToInput(draft({ targetPrice: "1800.5", stopPrice: "1550", group: "核心龙头" }))).toMatchObject({
      group: "核心龙头",
      targetPrice: 1800.5,
      stopPrice: 1550,
    })

    const hitTarget = entry({ code: "600519", targetPrice: 1650, stopPrice: 1400 })
    const hitStop = entry({ code: "000001", targetPrice: 15, stopPrice: 9.5 })
    const live: Record<string, WatchQuote> = {
      "600519": { code: "600519", name: "贵州茅台", price: 1660, changePct: 1, quoteAt: "2026-10-20 14:00:00" },
      "000001": { code: "000001", name: "平安银行", price: 9.2, changePct: -2, quoteAt: "2026-10-20 14:00:00" },
    }
    expect(watchAlertStatus(hitTarget, live["600519"])).toBe("hit-target")
    expect(watchAlertStatus(hitStop, live["000001"])).toBe("hit-stop")
    expect(countWatchAlerts([hitTarget, hitStop], live)).toEqual({ total: 2, target: 1, stop: 1 })

    expect(
      parseBatchWatchCodes("sh600519 贵州茅台, 000001.SZ\n300750; 111111 12.345678 600519 (920001)"),
    ).toEqual(["600519", "000001", "300750", "920001"])
  })
})
