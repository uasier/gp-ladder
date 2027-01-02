import { describe, expect, it } from "vitest"
import {
  DEFAULT_STRATEGY_ID,
  STRATEGIES,
  compareByStrategyScore,
  countStrategiesMatches,
  countStrategiesMatchesByBoard,
  detectChipDataCoverage,
  evaluateStrategyRow,
  groupByStrategyTier,
  parseSealMinutes,
  sortByStrategyScore,
} from "./strategies"
import { DEFAULT_HIGHLIGHT, type StockRow } from "./types"

// 神州信息型：箱体临界蓄势
const szxxLike: StockRow = {
  股票代码: "000555",
  股票简称: "神州信息",
  现价: "15.00",
  连涨天数: "1",
  今日涨跌幅: "6.99%",
  今日换手率: "17.79%",
  散户指数: "-3.88%",
  近日涨幅: "10.04,4.24,-4.88,6.99",
  筹码样本日: "65",
  筹码获利盘: "97.0%",
  筹码集中度: "6.3%",
  筹码成本: "13.80",
  筹码主峰: "14.43",
  距高点: "-8.48%",
  MA5乖离: "6.01%",
  MA20乖离: "8.74%",
  均线多头: "2",
  阳阴量比: "1.36",
  近5日涨幅: "9.65%",
  近5日均换手: "19.39%",
}

// 盐田港型：真空新高 + 低换手低乖离慢牛 + 低吸精选
const ytgLike: StockRow = {
  股票代码: "000088",
  股票简称: "盐田港",
  现价: "5.59",
  连涨天数: "7",
  连续涨跌幅: "18.00%",
  今日涨跌幅: "1.45%",
  今日换手率: "2.38%",
  累计换手率: "14.00%",
  "平均涨幅/天": "2.57%",
  "平均换手/天": "2.00%",
  散户指数: "-6.14%",
  近日涨幅: "5.02,3.44,0.74,1.10,1.45",
  筹码样本日: "65",
  筹码获利盘: "100.0%",
  筹码集中度: "5.5%",
  筹码成本: "4.67",
  筹码主峰: "4.53",
  距高点: "-0.18%",
  MA5乖离: "2.80%",
  MA20乖离: "14.01%",
  均线多头: "2",
  阳阴量比: "1.52",
  近5日涨幅: "12.25%",
  近5日均换手: "2.68%",
}

// 彩蝶实业型：高获利盘（97.1%）+ 温和单峰蓄势，仅 3 个月前上影针距高点 -10.33%、小盘单日散户 +2.06%
const cdsyLike: StockRow = {
  股票代码: "603073",
  股票简称: "彩蝶实业",
  现价: "20.40",
  连涨天数: "1",
  今日涨跌幅: "3.82%",
  今日换手率: "2.72%",
  散户指数: "2.06%",
  近日涨幅: "-2.08,5.92,6.27,-2.58,3.82",
  筹码样本日: "61",
  筹码获利盘: "97.1%",
  筹码集中度: "10.6%",
  筹码成本: "17.62",
  筹码主峰: "16.01",
  距高点: "-10.33%",
  MA5乖离: "5.02%",
  MA20乖离: "11.94%",
  均线多头: "2",
  近5日涨幅: "11.48%",
  近5日均换手: "3.33%",
}

// 达梦数据型：已进入高潮加速段（MA5乖离 +18.23%），默认 S1 排除，开启「含已加速」后纳入并标记放量加速
const dmClimax: StockRow = {
  股票代码: "688692",
  股票简称: "达梦数据",
  现价: "252.01",
  连涨天数: "6",
  今日涨跌幅: "19.03%",
  今日换手率: "8.37%",
  散户指数: "-0.70%",
  近日涨幅: "4.19,1.43,3.11,2.89,19.03",
  筹码样本日: "65",
  筹码获利盘: "94.0%",
  筹码集中度: "16.2%",
  筹码成本: "201.63",
  筹码主峰: "173.04",
  距高点: "-3.82%",
  MA5乖离: "18.23%",
  MA20乖离: "35.73%",
  均线多头: "2",
  阳阴量比: "2.25",
  近5日涨幅: "33.46%",
  近5日均换手: "5.08%",
}

// 弱势套牢股
const trappedRow: StockRow = {
  股票代码: "000999",
  股票简称: "弱势套牢",
  现价: "8.20",
  连涨天数: "0",
  今日涨跌幅: "-1.50%",
  今日换手率: "1.80%",
  散户指数: "3.20%",
  近日涨幅: "-2.00,-1.00,-1.50",
  筹码样本日: "65",
  筹码获利盘: "32.0%",
  筹码集中度: "18.5%",
  筹码成本: "9.80",
  筹码主峰: "10.10",
  距高点: "-28.50%",
  MA5乖离: "-2.10%",
  MA20乖离: "-8.40%",
  均线多头: "0",
  阳阴量比: "0.75",
  近5日涨幅: "-5.20%",
  近5日均换手: "1.80%",
}

// 昨涨今红池样本
const jjztSample: StockRow = {
  股票代码: "300100",
  股票简称: "竞价龙头",
  连涨天数: "2",
  今开涨幅: "5.60%",
  今日涨跌幅: "7.20%",
  昨日封板: "09:38:00",
  散户指数: "-4.10%",
}

// 涨停池样本：早盘干净首板 vs 午后炸板首板 vs 二板
const ztCleanFirst: StockRow = {
  股票代码: "600201",
  股票简称: "干净首板",
  连板天数: "1",
  连涨天数: "1",
  首次封板: "09:42:15",
  炸板次数: "0",
  今日换手率: "5.20%",
  散户指数: "-7.50%",
}
const ztMessyFirst: StockRow = {
  股票代码: "600202",
  股票简称: "炸板首板",
  连板天数: "1",
  连涨天数: "1",
  首次封板: "14:20:00",
  炸板次数: "2",
  今日换手率: "18.00%",
  散户指数: "3.10%",
}

describe("multi-source grouped strategy registry", () => {
  it("keeps 筹码轻·蓄势突破 as first default strategy and exposes all 7 strategies across 3 sources", () => {
    expect(STRATEGIES[0].id).toBe(DEFAULT_STRATEGY_ID)
    expect(STRATEGIES).toHaveLength(7)
    expect(STRATEGIES.find((s) => s.id === "jjzt-open-red")?.source).toBe("jjzt")
    expect(STRATEGIES.find((s) => s.id === "zt-strong-first-board")?.source).toBe("zt")
    expect(parseSealMinutes("09:42:15")).toBe(582)
    expect(parseSealMinutes("bad")).toBeNull()
  })

  it("screens coiled breakout vs climax vs low-vol vacuum accurately", () => {
    expect(evaluateStrategyRow("chip-coiled-breakout", szxxLike).matched).toBe(true)
    expect(evaluateStrategyRow("chip-coiled-breakout", ytgLike).matched).toBe(true)
    expect(evaluateStrategyRow("chip-coiled-breakout", cdsyLike).matched).toBe(true)
    expect(evaluateStrategyRow("chip-coiled-breakout", dmClimax).matched).toBe(false)
    // 开启「含已加速」后，达梦数据型高筹码真空放量突破标的被纳入并明确标示为放量加速
    const dmAccel = evaluateStrategyRow("chip-coiled-breakout", dmClimax, {
      includeBreakoutAccel: true,
    })
    expect(dmAccel.matched).toBe(true)
    expect(dmAccel.stageLabel).toBe("筹码真空·放量加速")
    expect(dmAccel.stageTone).toBe("warn")
    expect(evaluateStrategyRow("chip-coiled-breakout", trappedRow).matched).toBe(false)

    expect(evaluateStrategyRow("vacuum-steady-climb", ytgLike).matched).toBe(true)
    expect(evaluateStrategyRow("vacuum-steady-climb", szxxLike).matched).toBe(false)
  })

  it("evaluates merged strategies: steady-small-yang, jjzt-open-red, zt-strong-first-board, low-buy-accumulation & pullback toggle", () => {
    // 稳健小阳（近3日 0.74, 1.10, 1.45 均在 0~2%，且散户流出、换手<10%）
    expect(evaluateStrategyRow("steady-small-yang", ytgLike).matched).toBe(true)
    expect(evaluateStrategyRow("steady-small-yang", szxxLike).matched).toBe(false)

    // 低吸吸筹（精选 + 低换手 + 筹码收敛）
    expect(evaluateStrategyRow("low-buy-accumulation", ytgLike, { rule: DEFAULT_HIGHLIGHT }).matched).toBe(true)
    expect(evaluateStrategyRow("low-buy-accumulation", szxxLike, { rule: DEFAULT_HIGHLIGHT }).matched).toBe(false)
    // 缺失平均换手与今日换手时不得按 0% 放行低吸吸筹
    const missingTurnRow: StockRow = {
      ...ytgLike,
      股票代码: "009999",
      今日换手率: "6.50%",
      累计换手率: "",
      "平均换手/天": "",
    }
    expect(
      evaluateStrategyRow("low-buy-accumulation", missingTurnRow, { rule: DEFAULT_HIGHLIGHT }).matched,
    ).toBe(false)

    // 昨涨今红·竞价接力
    const eJjzt = evaluateStrategyRow("jjzt-open-red", jjztSample)
    expect(eJjzt.matched).toBe(true)
    expect(eJjzt.score).toBeGreaterThanOrEqual(70)

    // 早盘强封·干净首板
    expect(evaluateStrategyRow("zt-strong-first-board", ztCleanFirst).matched).toBe(true)
    expect(evaluateStrategyRow("zt-strong-first-board", ztMessyFirst).matched).toBe(false)

    // 近3-5日趋势支持「仅含回调」子开关
    expect(evaluateStrategyRow("recent-uptrend-pullback", ytgLike, { uptrendWithPullback: false }).matched).toBe(true)
    expect(evaluateStrategyRow("recent-uptrend-pullback", ytgLike, { uptrendWithPullback: true }).matched).toBe(false)
  })

  it("counts matches per data source, ranks, tiers, and reports chip coverage", () => {
    const counts = countStrategiesMatchesByBoard(
      {
        lxsz: [szxxLike, ytgLike, dmClimax, trappedRow],
        zt: [ztCleanFirst, ztMessyFirst],
        jjzt: [jjztSample],
      },
      true,
      { rule: DEFAULT_HIGHLIGHT },
    )
    expect(counts["chip-coiled-breakout"]).toBe(2)
    expect(counts["vacuum-steady-climb"]).toBe(1)
    expect(counts["steady-small-yang"]).toBe(1)
    expect(counts["low-buy-accumulation"]).toBe(1)
    expect(counts["jjzt-open-red"]).toBe(1)
    expect(counts["zt-strong-first-board"]).toBe(1)

    expect(countStrategiesMatches([szxxLike, ytgLike], true)["chip-coiled-breakout"]).toBe(2)

    const sorted = [szxxLike, ytgLike].sort((a, b) =>
      compareByStrategyScore("chip-coiled-breakout", a, b),
    )
    expect(sorted[0]["股票代码"]).toBe("000088")

    const groups = groupByStrategyTier(sorted, "chip-coiled-breakout")
    expect(groups[0].day).toBe(2)

    const cov = detectChipDataCoverage([szxxLike, trappedRow])
    expect(cov.hasChipMetrics).toBe(true)
    expect(cov.maxSampleDays).toBe(65)
    expect(cov.hasZeroDays).toBe(true)
  })

  it("memoizes evaluateStrategyRow per row & option key and matches sortByStrategyScore to comparator", () => {
    const ev1 = evaluateStrategyRow("chip-coiled-breakout", dmClimax, { includeBreakoutAccel: false })
    const ev2 = evaluateStrategyRow("chip-coiled-breakout", dmClimax, { includeBreakoutAccel: false })
    const evAccel = evaluateStrategyRow("chip-coiled-breakout", dmClimax, { includeBreakoutAccel: true })
    expect(ev2).toBe(ev1)
    expect(ev1.matched).toBe(false)
    expect(evAccel.matched).toBe(true)

    const sample = [trappedRow, szxxLike, cdsyLike, ytgLike, dmClimax]
    const expectedDesc = [...sample]
      .sort((a, b) => compareByStrategyScore("chip-coiled-breakout", a, b))
      .map((r) => r["股票代码"])
    const fastDesc = sortByStrategyScore(sample, "chip-coiled-breakout", "desc").map(
      (r) => r["股票代码"],
    )
    expect(fastDesc).toEqual(expectedDesc)

    const expectedAsc = [...sample]
      .sort((a, b) => -compareByStrategyScore("chip-coiled-breakout", a, b))
      .map((r) => r["股票代码"])
    const fastAsc = sortByStrategyScore(sample, "chip-coiled-breakout", "asc").map(
      (r) => r["股票代码"],
    )
    expect(fastAsc).toEqual(expectedAsc)
  })
})
