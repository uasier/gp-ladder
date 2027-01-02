import { describe, expect, it } from "vitest"
import { DEFAULT_FILTERS, DEFAULT_HIGHLIGHT, ZT_FILTERS, type StockRow } from "./types"
import {
  buildDetailUrl,
  buildTonghuashunAppUrl,
  buildTonghuashunPageUrl,
  countByDay,
  countMoreFilters,
  daysFromCounts,
  detectRecentUptrend,
  filterAndCountFacets,
  filterAndSort,
  filterRows,
  filtersWithoutFacet,
  formatDailyPctFilterLabel,
  formatUptrendSummary,
  formatVolumeRatio,
  getAvgPct,
  getAvgTurnover,
  getBodyPct,
  getPrice,
  getRecentDailyPcts,
  getRecentUptrend,
  getRetailIndex,
  getTodayTurnover,
  getVolumeRatio,
  groupByUptrendDays,
  hasActiveFilters,
  isDailyPctFilterActive,
  isNearDayHigh,
  matchesConsecutiveDailyPct,
  parseMetricNumber,
  shouldHighlight,
  topIndustries,
  topIndustriesFromCounts,
} from "./stock"

const qualified: StockRow = {
  股票代码: "000001",
  股票简称: "平安银行",
  连涨天数: "3",
  连续涨跌幅: "9.00%",
  累计换手率: "15.00%",
  今日换手率: "4.50%",
  散户指数: "-6.20%",
  所属行业: "银行",
  现价: "10.20",
  今日涨跌幅: "1.20%",
  近日涨幅: "1.20,1.50,1.20",
  "平均涨幅/天": "3.00%",
}

describe("shouldHighlight", () => {
  it("matches default 精选规则", () => {
    expect(shouldHighlight(qualified, DEFAULT_HIGHLIGHT)).toBe(true)
    expect(shouldHighlight({ ...qualified, 散户指数: "-5.00%" }, DEFAULT_HIGHLIGHT)).toBe(false)
    expect(shouldHighlight({ ...qualified, 今日换手率: "10.00%" }, DEFAULT_HIGHLIGHT)).toBe(false)
    expect(
      shouldHighlight({ ...qualified, 连涨天数: "5", 连续涨跌幅: "5.00%", "平均涨幅/天": "1.00%" }, DEFAULT_HIGHLIGHT),
    ).toBe(false)
  })
})

describe("filterAndSort", () => {
  it("defaults to 非 ST + 仅精选", () => {
    const rows = [
      qualified,
      { ...qualified, 股票代码: "000002", 股票简称: "ST示例", 散户指数: "-8.00%" },
      { ...qualified, 股票代码: "000003", 散户指数: "2.00%" },
    ]
    const filtered = filterAndSort(rows, DEFAULT_FILTERS, DEFAULT_HIGHLIGHT)
    expect(filtered.map((r) => r["股票代码"])).toEqual(["000001"])
  })

  it("filters by keyword and industry", () => {
    const rows = [
      qualified,
      { ...qualified, 股票代码: "600519", 股票简称: "贵州茅台", 所属行业: "白酒" },
    ]
    const filtered = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, keyword: "600519" },
      DEFAULT_HIGHLIGHT,
    )
    expect(filtered).toHaveLength(1)
    expect(filtered[0]["股票简称"]).toBe("贵州茅台")
  })

  it("retail out preset keeps negative index", () => {
    const rows = [
      { ...qualified, 股票代码: "1", 散户指数: "-1.00%", 今日换手率: "1%" },
      { ...qualified, 股票代码: "2", 散户指数: "1.00%", 今日换手率: "1%" },
    ]
    const filtered = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, retailRange: "out" },
      DEFAULT_HIGHLIGHT,
    )
    expect(filtered.map((r) => r["股票代码"])).toEqual(["1"])
  })
})

describe("volume ratio", () => {
  it.each([
    ["1.25", 1.25], [" 2.00 ", 2], ["0.00", 0],
    [undefined, null], ["", null], [" ", null], ["-", null], ["--", null],
    ["NaN", null], ["Infinity", null], ["-1.00", null], ["1.25%", null],
  ])("parses %s without treating missing values as zero", (raw, expected) => {
    expect(getVolumeRatio(raw === undefined ? {} : { 量比: raw })).toBe(expected)
  })

  it("formats ratios as multiples and missing data as a dash", () => {
    expect(formatVolumeRatio({ 量比: "1.2" })).toBe("1.20 倍")
    expect(formatVolumeRatio({ 量比: "0" })).toBe("0.00 倍")
    expect(formatVolumeRatio({})).toBe("--")
    expect(formatVolumeRatio({ 量比: "-" })).toBe("--")
  })

  const rows: StockRow[] = [
    { ...qualified, 股票代码: "zero", 量比: "0.00" },
    { ...qualified, 股票代码: "low", 量比: "0.80" },
    { ...qualified, 股票代码: "min", 量比: "1.00" },
    { ...qualified, 股票代码: "mid", 量比: "1.25" },
    { ...qualified, 股票代码: "max", 量比: "2.00" },
    { ...qualified, 股票代码: "high", 量比: "2.01" },
    { ...qualified, 股票代码: "missing" },
    { ...qualified, 股票代码: "blank", 量比: "" },
    { ...qualified, 股票代码: "placeholder", 量比: "-" },
    { ...qualified, 股票代码: "invalid", 量比: "NaN" },
  ]

  it.each([
    [1, 2, ["min", "mid", "max"]],
    [1.25, null, ["mid", "max", "high"]],
    [null, 1, ["zero", "low", "min"]],
    [0, 0, ["zero"]],
    [1.25, 1.25, ["mid"]],
    [2, 1, []],
  ] as [number | null, number | null, string[]][])(
    "filters inclusive range %s to %s",
    (volumeRatioMin, volumeRatioMax, expected) => {
      const filtered = filterAndSort(
        rows, { ...DEFAULT_FILTERS, volumeRatioMin, volumeRatioMax }, DEFAULT_HIGHLIGHT,
      )
      expect(filtered.map((row) => row["股票代码"])).toEqual(expected)
    },
  )

  it("keeps old snapshots and clears the range with the default filters", () => {
    expect(filterAndSort(rows, DEFAULT_FILTERS, DEFAULT_HIGHLIGHT)).toHaveLength(rows.length)
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, volumeRatioMin: 0 })).toBe(true)
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, volumeRatioMax: 2 })).toBe(true)
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false)
  })

  it("combines with other filters and remains active in facet counts", () => {
    const filtered = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, volumeRatioMin: 1, volumeRatioMax: 2, keyword: "mid" },
      DEFAULT_HIGHLIGHT,
    )
    expect(filtered.map((row) => row["股票代码"])).toEqual(["mid"])
    const filters = { ...DEFAULT_FILTERS, volumeRatioMin: 1, volumeRatioMax: 2, exactDay: 4 }
    expect(filterAndSort(rows, filters, DEFAULT_HIGHLIGHT)).toHaveLength(0)
    const facet = filterAndSort(rows, filtersWithoutFacet(filters, "exactDay"), DEFAULT_HIGHLIGHT)
    expect(countByDay(facet)).toEqual({ 3: 3 })
    expect(topIndustries(facet)).toEqual([{ name: "银行", count: 3 }])
  })
})

describe("helpers", () => {
  it("builds eastmoney url by exchange prefix", () => {
    expect(buildDetailUrl("000001")).toContain("/sz000001.html")
    expect(buildDetailUrl("600519")).toContain("/sh600519.html")
  })

  it("builds tonghuashun stock page and app urls", () => {
    expect(buildTonghuashunPageUrl("600519")).toBe("https://m.10jqka.com.cn/stockpage/hs_600519/")
    expect(buildTonghuashunPageUrl("000001")).toBe("https://m.10jqka.com.cn/stockpage/hs_000001/")
    expect(buildTonghuashunPageUrl("300750")).toBe("https://m.10jqka.com.cn/stockpage/hs_300750/")
    expect(buildTonghuashunPageUrl("920027")).toBe("https://m.10jqka.com.cn/stockpage/151_920027/")
    expect(buildTonghuashunPageUrl("830799")).toBe("https://m.10jqka.com.cn/stockpage/145_830799/")
    expect(buildTonghuashunPageUrl("abc")).toBe("#")

    expect(buildTonghuashunAppUrl("600519")).toBe(
      "amihexin://command=gotopage&clientUrl=client.html?action=ymtz^webid=2205^stockcode=600519^marketid=17",
    )
    expect(buildTonghuashunAppUrl("000001")).toContain("marketid=33")
    expect(buildTonghuashunAppUrl("920027")).toContain("marketid=151")
    expect(buildTonghuashunAppUrl("")).toBe("")
  })

  it("parses retail / avg / price", () => {
    expect(getBodyPct({ 实体涨幅: "2.10%" })).toBeCloseTo(2.1)
    expect(getRetailIndex(qualified)).toBeCloseTo(-6.2)
    expect(getAvgPct(qualified)).toBeCloseTo(3)
    expect(getPrice(qualified)).toBeCloseTo(10.2)
  })

  it("detects active filters", () => {
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false)
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, keyword: "平安" })).toBe(true)
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, onlyHighlight: false })).toBe(true)
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, nearDayHigh: true })).toBe(true)
  })

  it("does not zero other day chips when one day is selected", () => {
    const rows = [
      { ...qualified, 股票代码: "1", 连涨天数: "3" },
      { ...qualified, 股票代码: "2", 连涨天数: "4" },
    ]
    const filters = { ...DEFAULT_FILTERS, onlyHighlight: false, exactDay: 3 }
    expect(filterAndSort(rows, filters, DEFAULT_HIGHLIGHT)).toHaveLength(1)
    const facet = filterAndSort(rows, filtersWithoutFacet(filters, "exactDay"), DEFAULT_HIGHLIGHT)
    const counts = countByDay(facet)
    expect(counts[3]).toBe(1)
    expect(counts[4]).toBe(1)
    expect(daysFromCounts(counts, filters.exactDay)).toEqual([4, 3])
  })

  it("industry chip counts follow 仅精选 so empty industries are not advertised", () => {
    const rows = [
      qualified,
      { ...qualified, 股票代码: "2", 所属行业: "白酒", 散户指数: "2.00%", 今日换手率: "1%" },
    ]
    const facet = filterAndSort(
      rows,
      filtersWithoutFacet(DEFAULT_FILTERS, "industry"),
      DEFAULT_HIGHLIGHT,
    )
    const chips = topIndustries(facet, 12, "all")
    expect(chips.find((item) => item.name === "银行")?.count).toBe(1)
    expect(chips.find((item) => item.name === "白酒")).toBeUndefined()
    const listed = filterAndSort(rows, { ...DEFAULT_FILTERS, industry: "银行" }, DEFAULT_HIGHLIGHT)
    expect(listed).toHaveLength(1)
  })

  it("treats price within 0.5% of the day high as 现价近最高", () => {
    expect(isNearDayHigh({ ...qualified, 现价: "10.00", 今高: "10.00" })).toBe(true)
    expect(isNearDayHigh({ ...qualified, 现价: "9.95", 今高: "10.00" })).toBe(true)
    expect(isNearDayHigh({ ...qualified, 现价: "10.05", 今高: "10.00" })).toBe(true)
    expect(isNearDayHigh({ ...qualified, 现价: "9.94", 今高: "10.00" })).toBe(false)
    expect(isNearDayHigh({ ...qualified, 现价: "10.00", 今高: "" })).toBe(false)
  })

  it("filters 现价近最高", () => {
    const rows = [
      { ...qualified, 股票代码: "1", 现价: "10.00", 今高: "10.00" },
      { ...qualified, 股票代码: "2", 现价: "9.80", 今高: "10.00" },
    ]
    const filtered = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, nearDayHigh: true },
      DEFAULT_HIGHLIGHT,
    )
    expect(filtered.map((r) => r["股票代码"])).toEqual(["1"])
  })

  it("builds detail URLs for BSE and prefixed stock codes", () => {
    expect(buildDetailUrl("920027")).toBe("https://quote.eastmoney.com/bj920027.html")
    expect(buildDetailUrl("830799")).toBe("https://quote.eastmoney.com/bj830799.html")
    expect(buildDetailUrl("sh600519")).toBe("https://quote.eastmoney.com/sh600519.html")
  })

  it("matches 未知 industry filter against rows with blank industry", () => {
    const rows = [
      qualified,
      { ...qualified, 股票代码: "2", 所属行业: "" },
    ]
    const filtered = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, industry: "未知" },
      DEFAULT_HIGHLIGHT,
    )
    expect(filtered.map((r) => r["股票代码"])).toEqual(["2"])
  })

  it("compares active filters against board defaults and checks todayPctMax", () => {
    expect(hasActiveFilters(ZT_FILTERS, ZT_FILTERS)).toBe(false)
    expect(hasActiveFilters({ ...ZT_FILTERS, todayPctMax: 5 }, ZT_FILTERS)).toBe(true)
    expect(
      countMoreFilters({
        ...ZT_FILTERS,
        todayPctMin: 2,
        todayPctMax: 8,
        retailMax: -5,
        priceRange: "10-20",
        volumeRatioMin: 1.5,
      }),
    ).toBe(4)
  })

  it("treats placeholder dashes as missing instead of zero", () => {
    const dashed: StockRow = {
      ...qualified,
      现价: "--",
      "收盘价(元)": "9.85",
      散户指数: "--",
      今日换手率: "-",
    }
    expect(getPrice(dashed)).toBeCloseTo(9.85)
    expect(getRetailIndex(dashed)).toBeNull()
    expect(getTodayTurnover(dashed)).toBeNull()
    expect(shouldHighlight(dashed, DEFAULT_HIGHLIGHT)).toBe(false)
  })

  it("sorts missing values below negative numbers and excludes missing values from total range filters", () => {
    const rows: StockRow[] = [
      { ...qualified, 股票代码: "missing", 连续涨跌幅: "--", 累计换手率: "--" },
      { ...qualified, 股票代码: "neg", 连续涨跌幅: "-2.50%", 累计换手率: "3.00%" },
      { ...qualified, 股票代码: "pos", 连续涨跌幅: "5.00%", 累计换手率: "8.00%", "平均换手/天": "2.67%" },
    ]
    const sorted = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, sort: "pct" },
      DEFAULT_HIGHLIGHT,
    )
    expect(sorted.map((r) => r["股票代码"])).toEqual(["pos", "neg", "missing"])

    const ranged = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, pctTotalMin: -5, turnTotalMax: 5 },
      DEFAULT_HIGHLIGHT,
    )
    expect(ranged.map((r) => r["股票代码"])).toEqual(["neg"])
    expect(getAvgTurnover(rows[2])).toBeCloseTo(2.67)
  })

  it("pairs live price with intraday high, avoids retail bucket overlap, and routes SH ETF/B-share codes", () => {
    expect(isNearDayHigh({ ...qualified, 现价: "", "收盘价(元)": "10.00", 今高: "10.00" })).toBe(false)
    expect(buildDetailUrl("510300")).toBe("https://quote.eastmoney.com/sh510300.html")
    expect(buildDetailUrl("900901")).toBe("https://quote.eastmoney.com/sh900901.html")

    const bucketRows: StockRow[] = [
      { ...qualified, 股票代码: "zero", 散户指数: "0.00%" },
      { ...qualified, 股票代码: "five", 散户指数: "5.00%" },
      { ...qualified, 股票代码: "neg", 散户指数: "-2.00%" },
    ]
    const negBucket = filterAndSort(
      bucketRows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, retailRange: "-5-0" },
      DEFAULT_HIGHLIGHT,
    )
    const zeroFive = filterAndSort(
      bucketRows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, retailRange: "0-5" },
      DEFAULT_HIGHLIGHT,
    )
    const fiveTen = filterAndSort(
      bucketRows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, retailRange: "5-10" },
      DEFAULT_HIGHLIGHT,
    )
    expect(negBucket.map((r) => r["股票代码"])).toEqual(["neg"])
    expect(zeroFive.map((r) => r["股票代码"])).toEqual(["zero"])
    expect(fiveTen.map((r) => r["股票代码"])).toEqual(["five"])
  })

  it("single-pass filterAndCountFacets matches multi-pass filterRows + facet helpers", () => {
    const sample: StockRow[] = [
      { ...qualified, 股票代码: "000001", 股票简称: "银行A", 所属行业: "银行", 连涨天数: "3", 现价: "10.00", 今高: "10.00", 量比: "1.5" },
      { ...qualified, 股票代码: "000002", 股票简称: "白酒B", 所属行业: "白酒", 连涨天数: "4", 现价: "20.00", 今高: "20.05", 量比: "2.1" },
      { ...qualified, 股票代码: "000003", 股票简称: "银行C", 所属行业: "银行", 连涨天数: "4", 现价: "15.00", 今高: "16.00", 量比: "1.8" },
      { ...qualified, 股票代码: "000004", 股票简称: "ST芯片D", 所属行业: "半导体", 连涨天数: "5", 现价: "30.00", 今高: "30.00", 量比: "2.5" },
    ]
    const filters = {
      ...DEFAULT_FILTERS,
      onlyHighlight: false,
      exactDay: 4,
      industry: "银行",
      volumeRatioMin: 1.2,
    }
    const res = filterAndCountFacets(sample, filters, DEFAULT_HIGHLIGHT, true)
    expect(res.filtered).toEqual(filterRows(sample, filters, DEFAULT_HIGHLIGHT))
    const expectedDayRows = filterRows(sample, filtersWithoutFacet(filters, "exactDay"), DEFAULT_HIGHLIGHT)
    expect(res.dayCounts).toEqual(countByDay(expectedDayRows))
    expect(res.dayTotal).toBe(expectedDayRows.length)
    const expectedIndRows = filterRows(sample, filtersWithoutFacet(filters, "industry"), DEFAULT_HIGHLIGHT)
    expect(topIndustriesFromCounts(res.industryCounts, 12, filters.industry)).toEqual(
      topIndustries(expectedIndRows, 12, filters.industry),
    )

    expect(parseMetricNumber(12.5)).toBe(12.5)
    expect(parseMetricNumber("1,234.50%")).toBeCloseTo(1234.5)
    expect(parseMetricNumber(" -6.20 % ")).toBeCloseTo(-6.2)
    expect(parseMetricNumber("NaN")).toBeNull()
  })
})

describe("consecutive daily gain range filter", () => {
  const rows: StockRow[] = [
    // 5 天序列，前两天大涨/小涨，最近 3 天全部落在 1%~5% 内（含边界 1.00 和 5.00）
    { ...qualified, 股票代码: "tail3", 连涨天数: "5", 今日涨跌幅: "5.00%", 近日涨幅: "9.80,0.40,1.00,3.20,5.00" },
    // 最近 3 天里有一天 0.80% 低于下限 1%
    { ...qualified, 股票代码: "missLow", 连涨天数: "3", 今日涨跌幅: "3.00%", 近日涨幅: "0.80,2.50,3.00" },
    // 最近 3 天里有一天 6.50% 超出上限 5%
    { ...qualified, 股票代码: "missHigh", 连涨天数: "3", 今日涨跌幅: "2.00%", 近日涨幅: "2.10,6.50,2.00" },
    // 仅 2 天连续数据（停牌截断），不满足 3 天
    { ...qualified, 股票代码: "short2", 连涨天数: "2", 今日涨跌幅: "2.50%", 近日涨幅: "2.00,2.50" },
    // 含前一日小跌 -1.20%，验证负下限区间 [-2, 5] 也能准确命中
    { ...qualified, 股票代码: "withDip", 连涨天数: "2", 今日涨跌幅: "3.40%", 近日涨幅: "-1.20,2.10,3.40" },
    // 兼容无 `近日涨幅` 的旧缓存：可匹配 1 天，不可误匹配 3 天
    { ...qualified, 股票代码: "legacy1", 连涨天数: "3", 今日涨跌幅: "2.80%", 近日涨幅: "" },
  ]

  it("matches trailing N consecutive days where EVERY day is within [min, max]", () => {
    expect(getRecentDailyPcts(rows[0])).toEqual([9.8, 0.4, 1, 3.2, 5])
    expect(getRecentDailyPcts(rows[5])).toEqual([2.8])
    expect(matchesConsecutiveDailyPct([9.8, 1, 3.2, 5], 3, 1, 5)).toBe(true)
    expect(matchesConsecutiveDailyPct([9.8, 0.99, 3.2, 5], 3, 1, 5)).toBe(false)

    const hit3 = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: 3, dailyPctMin: 1, dailyPctMax: 5 },
      DEFAULT_HIGHLIGHT,
    )
    expect(hit3.map((r) => r["股票代码"])).toEqual(["tail3"])

    const hitDip = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: 3, dailyPctMin: -2, dailyPctMax: 5 },
      DEFAULT_HIGHLIGHT,
    )
    expect(hitDip.map((r) => r["股票代码"])).toEqual(["tail3", "missLow", "withDip"])

    const hitOneSided = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: 2, dailyPctMin: 2, dailyPctMax: null },
      DEFAULT_HIGHLIGHT,
    )
    expect(hitOneSided.map((r) => r["股票代码"])).toEqual(["tail3", "missLow", "missHigh", "short2", "withDip"])

    const hitSingleDay = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: 1, dailyPctMin: 2.5, dailyPctMax: 3.0 },
      DEFAULT_HIGHLIGHT,
    )
    expect(hitSingleDay.map((r) => r["股票代码"])).toEqual(["missLow", "legacy1", "short2"])

    // 倒挂区间不匹配任何股票
    const inverted = filterAndSort(
      rows,
      { ...DEFAULT_FILTERS, onlyHighlight: false, dailyPctDays: 3, dailyPctMin: 5, dailyPctMax: 1 },
      DEFAULT_HIGHLIGHT,
    )
    expect(inverted).toEqual([])
  })

  it("tracks active state, more-filter count, and concise pill labels", () => {
    expect(DEFAULT_FILTERS.dailyPctDays).toBe(3)
    expect(DEFAULT_FILTERS.dailyPctMin).toBe(0)
    expect(DEFAULT_FILTERS.dailyPctMax).toBe(2)
    expect(ZT_FILTERS.dailyPctDays).toBeNull()
    expect(ZT_FILTERS.dailyPctMin).toBeNull()
    expect(ZT_FILTERS.dailyPctMax).toBeNull()
    expect(formatDailyPctFilterLabel(DEFAULT_FILTERS)).toBe("连3天 0~2%")
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false)
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, dailyPctDays: null, dailyPctMin: null, dailyPctMax: null })).toBe(true)

    const f1 = { ...ZT_FILTERS, dailyPctDays: 3, dailyPctMin: 1, dailyPctMax: 5 }
    expect(isDailyPctFilterActive(f1)).toBe(true)
    expect(formatDailyPctFilterLabel(f1)).toBe("连3天 1~5%")
    expect(countMoreFilters(f1)).toBe(1)
    expect(hasActiveFilters(f1, ZT_FILTERS)).toBe(true)

    expect(formatDailyPctFilterLabel({ ...ZT_FILTERS, dailyPctDays: 4, dailyPctMin: 2, dailyPctMax: null })).toBe("连4天 ≥2%")
    expect(formatDailyPctFilterLabel({ ...ZT_FILTERS, dailyPctDays: 2, dailyPctMin: null, dailyPctMax: 6 })).toBe("连2天 ≤6%")

    // 仅填天数未填区间时未激活过滤
    const partial = { ...ZT_FILTERS, dailyPctDays: 3, dailyPctMin: null, dailyPctMax: null }
    expect(isDailyPctFilterActive(partial)).toBe(false)
    expect(countMoreFilters(partial)).toBe(0)
  })
})

describe("recent 3-5 day sustained uptrend discovery", () => {
  it("detects 3-5 day uptrends including intermediate dips and today mild pullbacks", () => {
    // 5日阶梯上涨（中间1次回调）
    const t5 = detectRecentUptrend([-3.0, 3.0, 2.0, -1.5, 2.5, 1.5])
    expect(t5).not.toBeNull()
    expect(t5!.days).toBe(5)
    expect(t5!.upDays).toBe(4)
    expect(t5!.downDays).toBe(1)
    expect(t5!.hasPullback).toBe(true)
    expect(t5!.totalPct).toBeCloseTo(7.66, 1)
    expect(formatUptrendSummary(t5!)).toBe("5日趋势 +7.7% · 4阳1阴")

    // 5日进二退一（2次不连续温和回调）
    const t5TwoDip = detectRecentUptrend([2.5, -0.8, 2.8, -0.6, 2.2])
    expect(t5TwoDip).not.toBeNull()
    expect(t5TwoDip!.days).toBe(5)
    expect(t5TwoDip!.upDays).toBe(3)
    expect(t5TwoDip!.downDays).toBe(2)

    // 4日连涨后今日温和回调（连涨天数=0 场景，依赖全市场刷新）
    const t4TodayDip = detectRecentUptrend([-2.0, 3.0, 2.0, 2.5, -1.2])
    expect(t4TodayDip).not.toBeNull()
    expect(t4TodayDip!.days).toBe(4)
    expect(t4TodayDip!.hasPullback).toBe(true)
    expect(t4TodayDip!.totalPct).toBeCloseTo(6.39, 1)

    // 3日纯连阳（无回调）
    const t3Pure = detectRecentUptrend([1.2, 1.5, 1.8])
    expect(t3Pure).not.toBeNull()
    expect(t3Pure!.days).toBe(3)
    expect(t3Pure!.hasPullback).toBe(false)
    expect(formatUptrendSummary(t3Pure!)).toBe("3日趋势 +4.6% · 3连阳")
  })

  it("rejects non-uptrend shapes: spike-then-bleed, consecutive downs, deep crash, flat chop, and rebound-only", () => {
    // 冲高后连跌2天
    expect(detectRecentUptrend([9.5, -1.8, -1.5, 0.5])).toBeNull()
    // 连跌后单日反抽
    expect(detectRecentUptrend([-3.0, -2.0, 6.0])).toBeNull()
    // 单日大跌 -5% 剧烈震荡
    expect(detectRecentUptrend([5.0, -5.0, 4.0, 1.0])).toBeNull()
    // 横盘窄幅震荡（累计 < 2%）
    expect(detectRecentUptrend([0.5, 0.4, -0.3, 0.6])).toBeNull()
    // 首日大涨后横盘回落（末日低于首日）
    expect(detectRecentUptrend([8.0, 0.5, -2.0])).toBeNull()
    // 数据不足 3 天
    expect(detectRecentUptrend([3.0, 4.0])).toBeNull()
  })

  it("filters, toggles pullback-only, groups by trend window, and sorts by trendPct", () => {
    const rows: StockRow[] = [
      { ...qualified, 股票代码: "000001", 连涨天数: "0", 连续涨跌幅: "-1.20%", 今日涨跌幅: "-1.20%", 近日涨幅: "3.00,2.00,2.50,-1.20" },
      { ...qualified, 股票代码: "000002", 连涨天数: "5", 连续涨跌幅: "12.00%", 今日涨跌幅: "2.00%", 近日涨幅: "2.50,2.00,2.50,2.50,2.00" },
      { ...qualified, 股票代码: "000003", 连涨天数: "1", 连续涨跌幅: "6.00%", 今日涨跌幅: "6.00%", 近日涨幅: "-3.00,-2.00,6.00" },
      { ...qualified, 股票代码: "000004", 连涨天数: "2", 连续涨跌幅: "4.50%", 今日涨跌幅: "2.20%", 近日涨幅: "2.00,-1.00,2.50,2.20" },
    ]
    expect(getRecentUptrend(rows[0])?.days).toBe(4)
    expect(getRecentUptrend(rows[2])).toBeNull()

    const trendAll = filterAndSort(
      rows,
      { ...ZT_FILTERS, recentUptrend: true, sort: "trendPct" },
      DEFAULT_HIGHLIGHT,
    )
    expect(trendAll.map((r) => r["股票代码"])).toEqual(["000002", "000001", "000004"])

    const pullbackOnly = filterAndSort(
      rows,
      { ...ZT_FILTERS, recentUptrend: true, uptrendWithPullback: true, sort: "trendPct" },
      DEFAULT_HIGHLIGHT,
    )
    expect(pullbackOnly.map((r) => r["股票代码"])).toEqual(["000001", "000004"])

    const groups = groupByUptrendDays(trendAll)
    expect(groups.map((g) => g.day)).toEqual([5, 4])
    expect(groups[1].items.map((r) => r["股票代码"])).toEqual(["000001", "000004"])

    expect(hasActiveFilters({ ...DEFAULT_FILTERS, recentUptrend: true })).toBe(true)
  })

  it("supports profitRatio, firstSeal, and openGainPct sort keys and ignores orphan dailyPctDays in hasActiveFilters", () => {
    const rows: StockRow[] = [
      { 股票代码: "000001", 筹码获利盘: "82.5%", 首次封板: "10:15:00", 今开涨幅: "+1.20%" },
      { 股票代码: "000002", 筹码获利盘: "96.0%", 首次封板: "09:30:05", 今开涨幅: "+4.80%" },
      { 股票代码: "000003", 筹码获利盘: "", 首次封板: "", 今开涨幅: "" },
    ]
    expect(filterAndSort(rows, { ...ZT_FILTERS, sort: "profitRatio" }, DEFAULT_HIGHLIGHT).map((r) => r["股票代码"])).toEqual([
      "000002",
      "000001",
      "000003",
    ])
    // 封板越早越强：desc 时早封排前，缺失值始终垫底
    expect(filterAndSort(rows, { ...ZT_FILTERS, sort: "firstSeal" }, DEFAULT_HIGHLIGHT).map((r) => r["股票代码"])).toEqual([
      "000002",
      "000001",
      "000003",
    ])
    expect(
      filterAndSort(rows, { ...ZT_FILTERS, sort: "openGainPct" }, DEFAULT_HIGHLIGHT).map((r) => r["股票代码"]),
    ).toEqual(["000002", "000001", "000003"])
    // 仅填写天数但上下限皆空时不应被视作生效筛选
    expect(hasActiveFilters({ ...ZT_FILTERS, dailyPctDays: 3, dailyPctMin: null, dailyPctMax: null }, ZT_FILTERS)).toBe(false)

    // 缺失平均涨幅/天与平均换手/天的行在降序排序中应垫底，不可排在负涨幅标的之前
    const avgRows: StockRow[] = [
      { 股票代码: "000001", 连涨天数: "0", 连续涨跌幅: "", "平均涨幅/天": "", "平均换手/天": "" },
      { 股票代码: "000002", 连涨天数: "0", 连续涨跌幅: "-1.50%", "平均涨幅/天": "-1.50%", "平均换手/天": "2.00%" },
      { 股票代码: "000003", 连涨天数: "2", 连续涨跌幅: "6.00%", "平均涨幅/天": "3.00%", "平均换手/天": "5.00%" },
    ]
    expect(
      filterAndSort(avgRows, { ...ZT_FILTERS, sort: "avgPct" }, DEFAULT_HIGHLIGHT).map((r) => r["股票代码"]),
    ).toEqual(["000003", "000002", "000001"])
    expect(
      filterAndSort(avgRows, { ...ZT_FILTERS, sort: "avgTurnover" }, DEFAULT_HIGHLIGHT).map((r) => r["股票代码"]),
    ).toEqual(["000003", "000002", "000001"])
  })
})

