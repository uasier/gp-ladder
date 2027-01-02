import { COILED_THRESHOLDS } from "./chipAnalysis"
import {
  getAvgTurnoverNullable,
  getOpenGainPct,
  getPrice,
  getRecentDailyPcts,
  getRecentUptrend,
  getRetailIndex,
  getTodayPct,
  getTodayTurnover,
  isStStock,
  matchesConsecutiveDailyPct,
  parseMetricNumber,
  shouldHighlight,
} from "./stock"
import { DEFAULT_HIGHLIGHT, type BoardKind, type HighlightRule, type StockRow } from "./types"

export type StrategyId =
  | "chip-coiled-breakout"
  | "vacuum-steady-climb"
  | "recent-uptrend-pullback"
  | "steady-small-yang"
  | "jjzt-open-red"
  | "zt-strong-first-board"
  | "low-buy-accumulation"

export type StrategyGroupId = "chip-trend" | "relay" | "accumulation"

export type StrategyStageTone = "accent" | "ok" | "warn" | "muted"

export type StrategyEvalOptions = {
  rule?: HighlightRule
  uptrendWithPullback?: boolean
  includeBreakoutAccel?: boolean
}

export type StrategyRowTelemetry = {
  sampleDays: number
  profitRatio: number | null
  overheadTotal: number | null
  conc70: number | null
  avgCost: number | null
  peakPrice: number | null
  costDiffPct: number | null
  fromHighPct: number | null
  biasMa5: number | null
  biasMa20: number | null
  maBullLevel: number
  upDownVolRatio: number | null
  ret5: number | null
  turn5: number | null
  retail: number | null
}

export type StrategyEvaluation = {
  matched: boolean
  score: number
  stageLabel: string
  stageTone: StrategyStageTone
  summaryBadge: string
}

export type StrategyDefinition = {
  id: StrategyId
  group: StrategyGroupId
  source: BoardKind
  sourceLabel: string
  name: string
  shortName: string
  tagline: string
  referenceNote: string
  rules: string[]
  requiresChipMetrics: boolean
  supportsPullbackToggle?: boolean
  supportsAccelToggle?: boolean
  evaluate: (
    item: StockRow,
    t: StrategyRowTelemetry,
    rule: HighlightRule,
    options?: StrategyEvalOptions,
  ) => StrategyEvaluation
}

export const STRATEGY_GROUPS: readonly { id: StrategyGroupId; label: string }[] = [
  { id: "chip-trend", label: "筹码与趋势" },
  { id: "relay", label: "短线接力" },
  { id: "accumulation", label: "资金低吸" },
]

export const DEFAULT_STRATEGY_ID: StrategyId = "chip-coiled-breakout"

const telemetryCache = new WeakMap<StockRow, StrategyRowTelemetry>()

export function getRowStrategyTelemetry(item: StockRow): StrategyRowTelemetry {
  const cached = telemetryCache.get(item)
  if (cached) return cached

  const sampleDays = Math.max(0, Math.trunc(parseMetricNumber(item["筹码样本日"]) ?? 0))
  const profitRatio = parseMetricNumber(item["筹码获利盘"])
  const avgCost = parseMetricNumber(item["筹码成本"])
  const price = getPrice(item)
  const costDiffPct =
    price != null && avgCost != null && avgCost > 0
      ? ((price / avgCost) - 1) * 100
      : null

  const telemetry: StrategyRowTelemetry = {
    sampleDays,
    profitRatio,
    overheadTotal: profitRatio != null ? Math.max(0, 100 - profitRatio) : null,
    conc70: parseMetricNumber(item["筹码集中度"]),
    avgCost,
    peakPrice: parseMetricNumber(item["筹码主峰"]),
    costDiffPct,
    fromHighPct: parseMetricNumber(item["距高点"]),
    biasMa5: parseMetricNumber(item["MA5乖离"]),
    biasMa20: parseMetricNumber(item["MA20乖离"]),
    maBullLevel: Math.max(0, Math.trunc(parseMetricNumber(item["均线多头"]) ?? 0)),
    upDownVolRatio: parseMetricNumber(item["阳阴量比"]),
    ret5: parseMetricNumber(item["近5日涨幅"]),
    turn5: parseMetricNumber(item["近5日均换手"]),
    retail: getRetailIndex(item),
  }
  telemetryCache.set(item, telemetry)
  return telemetry
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

/** 解析 `HH:MM:SS` / `HH:MM` 封板时间为分钟数（如 09:35 -> 575）。 */
export function parseSealMinutes(raw: string | undefined): number | null {
  if (!raw) return null
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})/)
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 9 || hh > 15 || mm < 0 || mm > 59) {
    return null
  }
  return hh * 60 + mm
}

export const STRATEGIES: readonly StrategyDefinition[] = [
  {
    id: "chip-coiled-breakout",
    group: "chip-trend",
    source: "lxsz",
    sourceLabel: "全市场",
    name: "筹码轻·蓄势突破",
    shortName: "筹码轻·蓄势",
    tagline: "上方无密集套牢 + 下方单峰锁定 + 均线多头量价健康 + 低乖离真蓄势（支持一键切入已加速突破）",
    referenceNote: "对标：神州信息 / 彩蝶实业（临界蓄势）、盐田港（真空慢牛）；开「含已加速」覆盖达梦数据型",
    rules: [
      "获利盘 ≥ 85%（上方套牢 < 15%）",
      "距阶段高点 ≥ -12%（获利 ≥ 95% 放宽至 -15%）",
      "70%集中度 ≤ 12.5% · 成本溢价 2%~20%",
      "均线多头 · 10日阳阴量比 ≥ 1.15x · 散户 ≤ +5%（流出加分）",
      "MA5乖离 ≤ 7.5% · MA20乖离 ≤ 18% · 5日涨幅 2%~16%（开「含已加速」放宽追涨上限）",
    ],
    requiresChipMetrics: true,
    supportsAccelToggle: true,
    evaluate: (_item, t, _rule, options) => {
      if (
        t.profitRatio == null ||
        t.conc70 == null ||
        t.fromHighPct == null ||
        t.biasMa5 == null ||
        t.biasMa20 == null ||
        t.costDiffPct == null ||
        t.ret5 == null
      ) {
        return {
          matched: false,
          score: 0,
          stageLabel: "缺筹码样本",
          stageTone: "muted",
          summaryBadge: "",
        }
      }

      const highFloor = t.profitRatio >= 95 ? -15 : -12
      const passOverhead = t.profitRatio >= COILED_THRESHOLDS.profitMin && t.fromHighPct >= highFloor
      const needMaLevel = t.sampleDays >= 60 ? 2 : 1
      const passMa = t.maBullLevel >= needMaLevel
      const passVol = t.upDownVolRatio == null || t.upDownVolRatio >= COILED_THRESHOLDS.volRatioMin
      // 散户 ≤ +5% 排除主力明显派发，同时保留散户净流出（< 0）作为高契合度加分项，避免误伤小盘缩量蓄势股。
      const passRetail = t.retail == null || t.retail <= COILED_THRESHOLDS.retailMax
      const passCore =
        passOverhead &&
        passMa &&
        passVol &&
        passRetail &&
        t.costDiffPct >= COILED_THRESHOLDS.costDiffMin &&
        t.ret5 >= COILED_THRESHOLDS.ret5Min

      const isCoiled =
        t.conc70 <= COILED_THRESHOLDS.conc70Max &&
        t.costDiffPct <= COILED_THRESHOLDS.costDiffMax &&
        t.biasMa5 <= COILED_THRESHOLDS.biasMa5Max &&
        t.biasMa20 <= COILED_THRESHOLDS.biasMa20Max &&
        t.ret5 <= COILED_THRESHOLDS.ret5Max
      const isAccel =
        !isCoiled &&
        Boolean(options?.includeBreakoutAccel) &&
        t.conc70 <= 16.5 &&
        t.costDiffPct <= 45 &&
        t.biasMa5 <= 25 &&
        t.biasMa20 <= 45 &&
        t.ret5 <= 50

      const matched = passCore && (isCoiled || isAccel)

      const base = matched ? 45 : 0
      const sProfit = clamp01((t.profitRatio - 80) / 20) * 17
      const sConc = clamp01((13.5 - t.conc70) / 9) * 14
      const sBias = isAccel
        ? clamp01((26 - Math.max(0, t.biasMa5)) / 20) * 7
        : clamp01((9.5 - Math.max(0, t.biasMa5)) / 7.5) * 10
      const sVol = clamp01(((t.upDownVolRatio ?? 1.2) - 0.9) / 1.1) * 6
      const sHigh = clamp01((16 + Math.min(0, t.fromHighPct)) / 16) * 4
      const sRetail =
        t.retail != null && t.retail < 0
          ? clamp01(-t.retail / 4) * 4
          : t.retail != null && t.retail <= 2
            ? 1.5
            : 0.5
      const score = Math.round(Math.min(100, base + sProfit + sConc + sBias + sVol + sHigh + sRetail))

      const isVacuum = t.profitRatio >= 95 && t.fromHighPct >= -2.5 && (t.turn5 == null || t.turn5 <= 8)
      const stageLabel = isAccel
        ? "筹码真空·放量加速"
        : isVacuum
          ? "真空新高·慢牛蓄势"
          : "箱体上沿·临界蓄势"
      const stageTone: StrategyStageTone = isAccel ? "warn" : isVacuum ? "ok" : "accent"
      const summaryBadge = `获利${t.profitRatio.toFixed(0)}% · 集中${t.conc70.toFixed(1)}%`

      return { matched, score, stageLabel, stageTone, summaryBadge }
    },
  },
  {
    id: "vacuum-steady-climb",
    group: "chip-trend",
    source: "lxsz",
    sourceLabel: "全市场",
    name: "真空新高·低波慢牛",
    shortName: "真空低波",
    tagline: "获利盘 ≥ 95% 几乎零套牢、贴近阶段新高、低换手底峰锁仓、温和沿 5 日线爬坡",
    referenceNote: "对标：盐田港型（机构锁仓低波慢推）",
    rules: [
      "获利盘 ≥ 95%（近零套牢）",
      "距阶段高点 ≥ -2.5%",
      "70%集中度 ≤ 10.5%",
      "5日均换手 ≤ 6% · MA5乖离 0~6%",
      "均线多头 · 5日涨幅 2%~18%",
    ],
    requiresChipMetrics: true,
    evaluate: (_item, t) => {
      if (
        t.profitRatio == null ||
        t.conc70 == null ||
        t.fromHighPct == null ||
        t.biasMa5 == null ||
        t.ret5 == null
      ) {
        return { matched: false, score: 0, stageLabel: "缺筹码样本", stageTone: "muted", summaryBadge: "" }
      }
      const needMaLevel = t.sampleDays >= 60 ? 2 : 1
      const matched =
        t.profitRatio >= 95 &&
        t.fromHighPct >= -2.5 &&
        t.conc70 <= 10.5 &&
        (t.turn5 == null || t.turn5 <= 6.0) &&
        t.biasMa5 >= 0 &&
        t.biasMa5 <= 6.0 &&
        t.maBullLevel >= needMaLevel &&
        t.ret5 >= 2 &&
        t.ret5 <= 18

      const base = matched ? 45 : 0
      const sProfit = clamp01((t.profitRatio - 90) / 10) * 18
      const sConc = clamp01((12 - t.conc70) / 8) * 15
      const sTurn = clamp01((7 - (t.turn5 ?? 3)) / 6) * 12
      const sBias = clamp01((7 - Math.max(0, t.biasMa5)) / 5.5) * 10
      const score = Math.round(Math.min(100, base + sProfit + sConc + sTurn + sBias))
      return {
        matched,
        score,
        stageLabel: "真空新高·低波慢牛",
        stageTone: "ok",
        summaryBadge: `获利${t.profitRatio.toFixed(0)}% · 均换${t.turn5 != null ? `${t.turn5.toFixed(1)}%` : "--"}`,
      }
    },
  },
  {
    id: "recent-uptrend-pullback",
    group: "chip-trend",
    source: "lxsz",
    sourceLabel: "全市场",
    name: "近3-5日趋势·震荡上行",
    shortName: "3-5日趋势",
    tagline: "最近 3–5 个交易日整体持续上涨（允许中间或当日温和回调），站稳 MA20 且无深套压制",
    referenceNote: "统一融合「趋势发现」，支持切换仅看含回调买点",
    rules: [
      "近 3–5 日整体持续上涨（允许温和回调）",
      "无连续 2 日下跌 · 单日不深破 -4%",
      "站稳 MA20（MA20乖离 ≥ 0%）",
      "获利盘 ≥ 65%",
    ],
    requiresChipMetrics: false,
    supportsPullbackToggle: true,
    evaluate: (item, t, _rule, options) => {
      const trend = getRecentUptrend(item)
      if (!trend) {
        return { matched: false, score: 0, stageLabel: "", stageTone: "muted", summaryBadge: "" }
      }
      if (options?.uptrendWithPullback && !trend.hasPullback) {
        return { matched: false, score: 0, stageLabel: "", stageTone: "muted", summaryBadge: "" }
      }
      const passMa20 = t.biasMa20 == null || t.biasMa20 >= 0
      const passProfit = t.profitRatio == null || t.profitRatio >= 65
      const matched = passMa20 && passProfit
      const base = matched ? 40 : 0
      const sTrend = clamp01(trend.totalPct / 15) * 24
      const sDays = trend.days === 5 ? 16 : trend.days === 4 ? 11 : 7
      const sProfit = t.profitRatio != null ? clamp01((t.profitRatio - 50) / 50) * 12 : 7
      const sDipBonus = trend.hasPullback ? 8 : 4
      const score = Math.round(Math.min(100, base + sTrend + sDays + sProfit + sDipBonus))
      const shape = trend.downDays > 0 ? `${trend.upDays}阳${trend.downDays}阴` : `${trend.upDays}连阳`
      return {
        matched,
        score,
        stageLabel: trend.hasPullback ? `${trend.days}日趋势·含回调` : `${trend.days}日连阳趋势`,
        stageTone: trend.hasPullback ? "accent" : "ok",
        summaryBadge: `${trend.days}日 +${trend.totalPct.toFixed(1)}% · ${shape}`,
      }
    },
  },
  {
    id: "steady-small-yang",
    group: "chip-trend",
    source: "lxsz",
    sourceLabel: "全市场",
    name: "稳健小阳·主力吸筹",
    shortName: "稳健小阳",
    tagline: "连续 3 个交易日每日涨幅均在 0%–2% 温和慢推，叠加主力承接（散户净流出）与换手可控",
    referenceNote: "升级融合原默认「连3天 0~2% + 主力吸筹」战法",
    rules: [
      "近 3 个交易日每日涨幅均在 0% ~ 2%",
      "散户指数 < 0%（主力净吸筹）",
      "今日换手率 < 10%（温和不爆量）",
    ],
    requiresChipMetrics: false,
    evaluate: (item, t) => {
      const dailyPcts = getRecentDailyPcts(item)
      const passDaily = matchesConsecutiveDailyPct(dailyPcts, 3, 0, 2)
      if (!passDaily) {
        return { matched: false, score: 0, stageLabel: "", stageTone: "muted", summaryBadge: "" }
      }
      const todayTurn = getTodayTurnover(item)
      const passRetail = t.retail == null || t.retail < 0
      const passTurn = todayTurn == null || todayTurn < 10
      const matched = passRetail && passTurn

      const tail = dailyPcts.slice(dailyPcts.length - 3)
      const sum3 = tail.reduce((acc, v) => acc + v, 0)
      const base = matched ? 50 : 0
      const sGain = clamp01(sum3 / 6) * 18
      const sRetail = t.retail != null && t.retail < 0 ? clamp01(-t.retail / 8) * 16 : 6
      const sTurn = todayTurn != null ? clamp01((10 - todayTurn) / 9) * 10 : 5
      const sProfit = t.profitRatio != null ? clamp01((t.profitRatio - 60) / 40) * 6 : 3
      const score = Math.round(Math.min(100, base + sGain + sRetail + sTurn + sProfit))
      return {
        matched,
        score,
        stageLabel: t.retail != null && t.retail <= -5 ? "强吸筹·3连小阳" : "稳健3连小阳",
        stageTone: "ok",
        summaryBadge: `3日累计 +${sum3.toFixed(1)}%`,
      }
    },
  },
  {
    id: "jjzt-open-red",
    group: "relay",
    source: "jjzt",
    sourceLabel: "昨涨今红池",
    name: "昨涨今红·竞价接力",
    shortName: "昨涨今红",
    tagline: "昨日涨停且今日竞价高开红盘 2%–8%，追踪弱转强、高开承接与回封接力强度",
    referenceNote: "完整融入原「昨涨今红」板块，切换即自动同步昨日涨停池",
    rules: [
      "昨日收盘涨停",
      "今日集合竞价/开盘红盘 2% ~ 8%",
      "按竞价强度、连板身位、实体与散户资金综合打分",
    ],
    requiresChipMetrics: false,
    evaluate: (item, t) => {
      const openGain = getOpenGainPct(item)
      const todayPct = getTodayPct(item)
      const days = Number(item["连涨天数"]) || 1
      const sealMin = parseSealMinutes(item["昨日封板"])
      const matched = true

      const base = 52
      const sOpen = openGain != null ? clamp01((openGain - 2) / 6) * 18 : 8
      const sToday = todayPct != null ? clamp01((todayPct - 2) / 8) * 12 : 5
      const sSeal = sealMin != null ? clamp01((630 - sealMin) / 60) * 10 : 4
      const sRetail = t.retail != null && t.retail < 0 ? clamp01(-t.retail / 6) * 8 : 2
      const score = Math.round(Math.min(100, base + sOpen + sToday + sSeal + sRetail))
      const stageLabel =
        openGain != null && openGain >= 5
          ? `高开强承接 · 昨${days}板`
          : `竞价红盘 · 昨${days}板`
      return {
        matched,
        score,
        stageLabel,
        stageTone: openGain != null && openGain >= 5 ? "warn" : "accent",
        summaryBadge: `今开 ${item["今开涨幅"] || item["今日涨跌幅"] || "--"}`,
      }
    },
  },
  {
    id: "zt-strong-first-board",
    group: "relay",
    source: "zt",
    sourceLabel: "涨停池",
    name: "早盘强封·干净首板",
    shortName: "早盘首板",
    tagline: "基于涨停池筛选 10:00 前强势封板、零炸板且筹码承接良好的首板潜力股",
    referenceNote: "由涨停板块衍生：早封 + 零炸板 + 主力承接",
    rules: [
      "连板高度 = 1 板（首板启动）",
      "10:00 前首次封板（早盘主动抢筹）",
      "盘中炸板次数 = 0 次（封板坚决）",
      "散户指数 < 0% · 今日换手 < 15%",
    ],
    requiresChipMetrics: false,
    evaluate: (item, t) => {
      const days = Number(item["连板天数"] || item["连涨天数"]) || 0
      if (days !== 1) {
        return { matched: false, score: 0, stageLabel: "", stageTone: "muted", summaryBadge: "" }
      }
      const sealMin = parseSealMinutes(item["首次封板"])
      const breaks = parseMetricNumber(item["炸板次数"]) ?? 0
      const todayTurn = getTodayTurnover(item)
      const passSeal = sealMin != null ? sealMin <= 600 : true // 10:00 = 600 分钟；若历史回溯无封板时间则放行
      const passBreaks = breaks === 0
      const passRetail = t.retail == null || t.retail < 0
      const passTurn = todayTurn == null || todayTurn < 15
      const matched = passSeal && passBreaks && passRetail && passTurn

      const base = matched ? 54 : 0
      const sEarly = sealMin != null ? clamp01((600 - sealMin) / 30) * 20 : 8
      const sTurn = todayTurn != null ? clamp01((15 - todayTurn) / 13) * 14 : 6
      const sRetail = t.retail != null && t.retail < 0 ? clamp01(-t.retail / 8) * 12 : 4
      const score = Math.round(Math.min(100, base + sEarly + sTurn + sRetail))
      const sealStr = item["首次封板"] ? item["首次封板"].slice(0, 5) : "首板"
      return {
        matched,
        score,
        stageLabel: sealMin != null && sealMin <= 580 ? `秒板强封 · ${sealStr}` : `早盘净封 · ${sealStr}`,
        stageTone: "warn",
        summaryBadge: `首封 ${sealStr} · 0炸`,
      }
    },
  },
  {
    id: "low-buy-accumulation",
    group: "accumulation",
    source: "lxsz",
    sourceLabel: "全市场",
    name: "低吸吸筹·控盘整理",
    shortName: "低吸吸筹",
    tagline: "满足精选规则（散户大幅净流出、温和换手、稳定日均涨幅）且换手 ≤ 5%、筹码收敛的主力吸筹股",
    referenceNote: "升级融合原侧栏「低吸吸筹」策略方案",
    rules: [
      "满足精选规则（散户 < -5% · 换手 < 10% · 日均涨 > 1%）",
      "平均/当日换手 ≤ 5%（缩量控盘）",
      "筹码集中（70%集中度 ≤ 16% · 获利盘 ≥ 60%）",
    ],
    requiresChipMetrics: false,
    evaluate: (item, t, rule) => {
      if (!shouldHighlight(item, rule)) {
        return { matched: false, score: 0, stageLabel: "", stageTone: "muted", summaryBadge: "" }
      }
      const avgTurn = getAvgTurnoverNullable(item)
      const todayTurn = getTodayTurnover(item)
      const turnMetric =
        avgTurn != null && todayTurn != null ? Math.min(avgTurn, todayTurn) : (avgTurn ?? todayTurn)
      const passTurn = turnMetric != null && turnMetric <= 5.0
      const passChip =
        (t.conc70 == null || t.conc70 <= 16) &&
        (t.profitRatio == null || t.profitRatio >= 60)
      const matched = passTurn && passChip

      const base = matched ? 48 : 0
      const sRetail = t.retail != null ? clamp01((-t.retail - 5) / 10) * 20 : 6
      const sTurn = turnMetric != null ? clamp01((5 - turnMetric) / 4.5) * 14 : 0
      const sProfit = t.profitRatio != null ? clamp01((t.profitRatio - 60) / 40) * 10 : 5
      const sConc = t.conc70 != null ? clamp01((16 - t.conc70) / 10) * 8 : 4
      const score = Math.round(Math.min(100, base + sRetail + sTurn + sProfit + sConc))
      return {
        matched,
        score,
        stageLabel: "主力低吸·控盘吸筹",
        stageTone: "accent",
        summaryBadge: `散户 ${item["散户指数"] || "--"} · 换 ${item["今日换手率"] || "--"}`,
      }
    },
  },
]

const strategyById = new Map<StrategyId, StrategyDefinition>(
  STRATEGIES.map((s) => [s.id, s]),
)

export function getStrategy(id: StrategyId): StrategyDefinition {
  return strategyById.get(id) ?? STRATEGIES[0]
}

const evalCache = new WeakMap<StockRow, Map<string, StrategyEvaluation>>()

function strategyEvalCacheKey(
  strategyId: StrategyId,
  rule: HighlightRule,
  options?: StrategyEvalOptions,
): string {
  if (strategyId === "chip-coiled-breakout") {
    return options?.includeBreakoutAccel ? "chip-coiled-breakout:1" : "chip-coiled-breakout:0"
  }
  if (strategyId === "recent-uptrend-pullback") {
    return options?.uptrendWithPullback ? "recent-uptrend-pullback:1" : "recent-uptrend-pullback:0"
  }
  if (strategyId === "low-buy-accumulation") {
    return `low-buy-accumulation:${rule.retailMax}|${rule.todayTurnoverMax}|${rule.avgPctMin}`
  }
  return strategyId
}

export function evaluateStrategyRow(
  strategyId: StrategyId,
  item: StockRow,
  options?: StrategyEvalOptions,
): StrategyEvaluation {
  const def = getStrategy(strategyId)
  const rule = options?.rule ?? DEFAULT_HIGHLIGHT
  const cacheKey = strategyEvalCacheKey(def.id, rule, options)
  let byKey = evalCache.get(item)
  const hit = byKey?.get(cacheKey)
  if (hit) return hit
  const telemetry = getRowStrategyTelemetry(item)
  const res = def.evaluate(item, telemetry, rule, options)
  if (!byKey) {
    byKey = new Map()
    evalCache.set(item, byKey)
  }
  byKey.set(cacheKey, res)
  return res
}

export function countStrategiesMatchesByBoard(
  rowsByBoard: Partial<Record<BoardKind, StockRow[]>>,
  excludeSt: boolean,
  options?: StrategyEvalOptions,
): Record<StrategyId, number> {
  const counts: Record<StrategyId, number> = {
    "chip-coiled-breakout": 0,
    "vacuum-steady-climb": 0,
    "recent-uptrend-pullback": 0,
    "steady-small-yang": 0,
    "jjzt-open-red": 0,
    "zt-strong-first-board": 0,
    "low-buy-accumulation": 0,
  }
  for (let s = 0; s < STRATEGIES.length; s += 1) {
    const strat = STRATEGIES[s]
    const rows = rowsByBoard[strat.source]
    if (!rows || rows.length === 0) continue
    let hits = 0
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]
      if (excludeSt && isStStock(row["股票简称"])) continue
      if (evaluateStrategyRow(strat.id, row, options).matched) {
        hits += 1
      }
    }
    counts[strat.id] = hits
  }
  return counts
}

/** 兼容单榜单计数 helper（主要供单测或单一全市场快照场景使用）。 */
export function countStrategiesMatches(
  rows: StockRow[],
  excludeSt: boolean,
  options?: StrategyEvalOptions,
): Record<StrategyId, number> {
  return countStrategiesMatchesByBoard({ lxsz: rows }, excludeSt, options)
}

export function compareByStrategyScore(
  strategyId: StrategyId,
  a: StockRow,
  b: StockRow,
  options?: StrategyEvalOptions,
): number {
  const ea = evaluateStrategyRow(strategyId, a, options)
  const eb = evaluateStrategyRow(strategyId, b, options)
  if (eb.score !== ea.score) return eb.score - ea.score
  const ta = getRowStrategyTelemetry(a)
  const tb = getRowStrategyTelemetry(b)
  const pa = ta.profitRatio ?? -1
  const pb = tb.profitRatio ?? -1
  if (pb !== pa) return pb - pa
  return (a["股票代码"] || "").localeCompare(b["股票代码"] || "")
}

export function sortByStrategyScore(
  rows: StockRow[],
  strategyId: StrategyId,
  dir: "asc" | "desc" = "desc",
  options?: StrategyEvalOptions,
): StockRow[] {
  const keyed = rows.map((row) => ({
    row,
    score: evaluateStrategyRow(strategyId, row, options).score,
    profitRatio: getRowStrategyTelemetry(row).profitRatio ?? -1,
    code: row["股票代码"] || "",
  }))
  const sign = dir === "asc" ? -1 : 1
  keyed.sort((a, b) => {
    if (b.score !== a.score) return (b.score - a.score) * sign
    if (b.profitRatio !== a.profitRatio) return (b.profitRatio - a.profitRatio) * sign
    return a.code.localeCompare(b.code) * sign
  })
  return keyed.map((entry) => entry.row)
}

export function groupByStrategyTier(
  list: StockRow[],
  strategyId: StrategyId,
  options?: StrategyEvalOptions,
): { day: number; items: StockRow[] }[] {
  const high: StockRow[] = []
  const standard: StockRow[] = []
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    const ev = evaluateStrategyRow(strategyId, item, options)
    if (ev.score >= 78) high.push(item)
    else standard.push(item)
  }
  const out: { day: number; items: StockRow[] }[] = []
  if (high.length > 0) out.push({ day: 2, items: high })
  if (standard.length > 0) out.push({ day: 1, items: standard })
  return out
}

export function detectChipDataCoverage(rows: StockRow[]): {
  hasChipMetrics: boolean
  maxSampleDays: number
  hasZeroDays: boolean
} {
  let hasChipMetrics = false
  let maxSampleDays = 0
  let hasZeroDays = false
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]
    if (!hasZeroDays && (Number(r["连涨天数"]) || 0) === 0) hasZeroDays = true
    const t = getRowStrategyTelemetry(r)
    if (t.profitRatio != null) hasChipMetrics = true
    if (t.sampleDays > maxSampleDays) maxSampleDays = t.sampleDays
  }
  return { hasChipMetrics, maxSampleDays, hasZeroDays }
}
