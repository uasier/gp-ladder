import { getRetailIndex } from "./stock"
import type { KlineBar, StockRow } from "./types"

export const MIN_CYQ_BARS = 10

/** 与策略板块 S1「筹码轻·蓄势突破」共享的硬阈值，保证榜单筛选与详情诊断卡 100% 口径一致。 */
export const COILED_THRESHOLDS = {
  profitMin: 85,
  conc70Max: 12.5,
  costDiffMin: 2,
  costDiffMax: 20,
  biasMa5Max: 7.5,
  biasMa20Max: 18,
  ret5Min: 2,
  ret5Max: 16,
  volRatioMin: 1.15,
  retailMax: 5,
} as const

export type CyqBin = {
  price: number
  ratio: number
}

export type ChipStageId =
  | "coiled-breakout"
  | "vacuum-climb"
  | "climax-accel"
  | "overhead-pressure"
  | "consolidation"

export type ChipStageTone = "accent" | "ok" | "warn" | "muted"

export type ChipRuleCheck = {
  id: string
  label: string
  passed: boolean
  detail: string
}

export type StockChipAnalysis = {
  sampleDays: number
  close: number
  lastDate: string
  lastPct: number | null
  cyqBins: CyqBin[]
  profitRatio: number
  overheadTotal: number
  overheadBands: {
    near0to5: number
    mid5to15: number
    far15Plus: number
  }
  avgCost: number
  peakPrice: number
  costDiffPct: number
  conc70: number
  conc90: number
  p05: number
  p15: number
  p50: number
  p85: number
  p95: number
  ma5: number | null
  ma10: number | null
  ma20: number | null
  ma60: number | null
  ma120: number | null
  ma250: number | null
  biasMa5: number | null
  biasMa20: number | null
  biasMa60: number | null
  ret5: number | null
  ret20: number | null
  turn5: number | null
  turn20: number | null
  upDownVolRatio10d: number | null
  high60: number
  high120: number
  highAll: number
  fromHigh60Pct: number
  fromHigh120Pct: number
  fromHighAllPct: number
  maBullFull: boolean
  maBullShort: boolean
  stageId: ChipStageId
  stageLabel: string
  stageTone: ChipStageTone
  keyResist: string
  keySupport: string
  checks: ChipRuleCheck[]
  passedChecks: number
  verdict: string
}

function cyqQuantile(bins: CyqBin[], q: number): number {
  let acc = 0
  for (let i = 0; i < bins.length; i += 1) {
    acc += bins[i].ratio
    if (acc >= q) return bins[i].price
  }
  return bins.length > 0 ? bins[bins.length - 1].price : 0
}

function smaLast(bars: KlineBar[], period: number): number | null {
  if (bars.length < period) return null
  let sum = 0
  for (let i = bars.length - period; i < bars.length; i += 1) {
    const c = bars[i].close
    if (!Number.isFinite(c)) return null
    sum += c
  }
  return sum / period
}

function maxHighIn(bars: KlineBar[], lookback: number): { high: number; date: string } {
  const start = Math.max(0, bars.length - lookback)
  let best = -Infinity
  let date = ""
  for (let i = start; i < bars.length; i += 1) {
    const h = Math.max(bars[i].high, bars[i].close)
    if (h > best) {
      best = h
      date = bars[i].date
    }
  }
  return { high: Number.isFinite(best) ? best : 0, date }
}

type BaseChipStats = Omit<StockChipAnalysis, "checks" | "passedChecks"> & {
  highFloor: number
  passOverhead: boolean
  passLock: boolean
  volHealthy: boolean
  passCoiled: boolean
}

const baseChipStatsCache = new WeakMap<KlineBar[], Map<number, BaseChipStats | null>>()
const fullChipAnalysisCache = new WeakMap<KlineBar[], Map<string, StockChipAnalysis | null>>()

function computeBaseChipStats(bars: KlineBar[], binCount: number): BaseChipStats | null {
  let byBin = baseChipStatsCache.get(bars)
  if (byBin?.has(binCount)) return byBin.get(binCount) ?? null

  if (bars.length < MIN_CYQ_BARS) return null
  const last = bars[bars.length - 1]
  const cur = last.close
  if (!Number.isFinite(cur) || cur <= 0) return null

  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < bars.length; i += 1) {
    if (bars[i].low < lo) lo = bars[i].low
    if (bars[i].high > hi) hi = bars[i].high
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null
  const rawSpan = Math.max(hi - lo, cur * 0.02, 0.01)
  lo -= rawSpan * 0.02
  hi += rawSpan * 0.02
  const step = (hi - lo) / binCount
  const prices = new Float64Array(binCount)
  const dist = new Float64Array(binCount)
  for (let i = 0; i < binCount; i += 1) {
    prices[i] = lo + (i + 0.5) * step
  }

  // 若历史日线存在缺失换手率（如本地库补采历史段），按已有真实换手率中位数 + 振幅比例自校准估算，与后端 market_db.rs 保持一致。
  const observedTurns: number[] = []
  const observedAmps: number[] = []
  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i]
    if (b.turnover != null && Number.isFinite(b.turnover) && b.turnover > 0) {
      observedTurns.push(b.turnover)
    }
    if (b.close > 0 && b.high >= b.low) {
      observedAmps.push((b.high - b.low) / b.close)
    }
  }
  observedTurns.sort((a, b) => a - b)
  observedAmps.sort((a, b) => a - b)
  const medianTurn =
    observedTurns.length > 0 ? observedTurns[Math.floor(observedTurns.length / 2)] : 2.5
  const medianAmp =
    observedAmps.length > 0 ? Math.max(0.01, observedAmps[Math.floor(observedAmps.length / 2)]) : 0.035

  for (let idx = 0; idx < bars.length; idx += 1) {
    const b = bars[idx]
    let turnPct: number
    if (b.turnover != null && Number.isFinite(b.turnover) && b.turnover > 0) {
      turnPct = b.turnover
    } else {
      const amp = b.close > 0 && b.high >= b.low ? (b.high - b.low) / b.close : medianAmp
      const scale = Math.max(0.4, Math.min(2.5, amp / medianAmp))
      turnPct = Math.max(0.2, Math.min(25, medianTurn * scale))
    }
    const t = Math.max(0.0005, Math.min(1, turnPct / 100))
    const decay = 1 - t
    for (let i = 0; i < binCount; i += 1) {
      dist[i] *= decay
    }
    const bl = Math.min(b.low, b.open, b.close)
    const bh = Math.max(b.high, b.open, b.close)
    const avgP = Math.max(bl, Math.min(bh, (b.open + bh + bl + 2 * b.close) / 5))
    if (bh - bl < step * 0.5) {
      const bin = Math.max(0, Math.min(binCount - 1, Math.floor((avgP - lo) / step)))
      dist[bin] += t
    } else {
      const iStart = Math.max(0, Math.min(binCount - 1, Math.floor((bl - lo) / step)))
      const iEnd = Math.max(0, Math.min(binCount - 1, Math.floor((bh - lo) / step)))
      let wSum = 0
      const weights: number[] = new Array(iEnd - iStart + 1)
      for (let i = iStart; i <= iEnd; i += 1) {
        const p = prices[i]
        const raw = p <= avgP ? (p - bl) / Math.max(avgP - bl, 1e-6) : (bh - p) / Math.max(bh - avgP, 1e-6)
        const w = Math.max(0.05, raw)
        weights[i - iStart] = w
        wSum += w
      }
      if (wSum > 0) {
        for (let i = iStart; i <= iEnd; i += 1) {
          dist[i] += t * (weights[i - iStart] / wSum)
        }
      }
    }
  }

  let total = 0
  for (let i = 0; i < binCount; i += 1) total += dist[i]
  if (total <= 0) return null

  const cyqBins: CyqBin[] = new Array(binCount)
  let profit = 0
  let near0to5 = 0
  let mid5to15 = 0
  let far15Plus = 0
  let avgCost = 0
  let peakIdx = 0
  let peakVal = -1
  let overheadPeakPrice: number | null = null
  let overheadPeakVal = 0

  for (let i = 0; i < binCount; i += 1) {
    const ratio = dist[i] / total
    const p = prices[i]
    cyqBins[i] = { price: p, ratio }
    avgCost += p * ratio
    if (ratio > peakVal) {
      peakVal = ratio
      peakIdx = i
    }
    if (p <= cur) {
      profit += ratio
    } else {
      if (ratio > overheadPeakVal) {
        overheadPeakVal = ratio
        overheadPeakPrice = p
      }
      if (p <= cur * 1.05) near0to5 += ratio
      else if (p <= cur * 1.15) mid5to15 += ratio
      else far15Plus += ratio
    }
  }

  const profitRatio = Math.max(0, Math.min(100, profit * 100))
  const overheadTotal = Math.max(0, 100 - profitRatio)
  const peakPrice = prices[peakIdx]
  const costDiffPct = avgCost > 0 ? ((cur / avgCost) - 1) * 100 : 0
  const p05 = cyqQuantile(cyqBins, 0.05)
  const p15 = cyqQuantile(cyqBins, 0.15)
  const p50 = cyqQuantile(cyqBins, 0.50)
  const p85 = cyqQuantile(cyqBins, 0.85)
  const p95 = cyqQuantile(cyqBins, 0.95)
  // 深前复权可能导致历史价格出现非正分位（p15/p05 <= 0），此时以 2×现价作分母并夹紧到 [0, 100] 防止分母趋零爆表。
  const safeConc = (loQ: number, hiQ: number): number => {
    if (!Number.isFinite(loQ) || !Number.isFinite(hiQ) || hiQ < loQ) return 0
    const denom = loQ > 0 ? hiQ + loQ : Math.max(cur * 2, 1e-6)
    return Math.max(0, Math.min(100, ((hiQ - loQ) / denom) * 100))
  }
  const conc70 = safeConc(p15, p85)
  const conc90 = safeConc(p05, p95)

  const ma5 = smaLast(bars, 5)
  const ma10 = smaLast(bars, 10)
  const ma20 = smaLast(bars, 20)
  const ma60 = smaLast(bars, 60)
  const ma120 = smaLast(bars, 120)
  const ma250 = smaLast(bars, 250)
  const biasMa5 = ma5 && ma5 > 0 ? ((cur / ma5) - 1) * 100 : null
  const biasMa20 = ma20 && ma20 > 0 ? ((cur / ma20) - 1) * 100 : null
  const biasMa60 = ma60 && ma60 > 0 ? ((cur / ma60) - 1) * 100 : null
  const maBullShort = Boolean(ma5 != null && ma10 != null && ma20 != null && cur > ma5 && ma5 > ma10 && ma10 > ma20)
  const maBullFull = Boolean(maBullShort && (ma60 == null || cur > ma60))

  const ret5 = bars.length >= 6 && bars[bars.length - 6].close > 0
    ? ((cur / bars[bars.length - 6].close) - 1) * 100
    : null
  const ret20 = bars.length >= 21 && bars[bars.length - 21].close > 0
    ? ((cur / bars[bars.length - 21].close) - 1) * 100
    : null

  const avgTurn = (n: number): number | null => {
    const start = Math.max(0, bars.length - n)
    let sum = 0
    let cnt = 0
    for (let i = start; i < bars.length; i += 1) {
      const t = bars[i].turnover
      if (t != null && Number.isFinite(t) && t >= 0) {
        sum += t
        cnt += 1
      }
    }
    return cnt > 0 ? sum / cnt : null
  }
  const turn5 = avgTurn(5)
  const turn20 = avgTurn(20)

  // 近 10 日阳阴量比：同一 10 日窗口内严格统一单位（全用成交量或全用换手率），防止部分交易日缺成交量导致万手与百分比混算。
  let upSum = 0
  let upCnt = 0
  let dnSum = 0
  let dnCnt = 0
  const volStart = Math.max(0, bars.length - 10)
  const winLen = bars.length - volStart
  let validVolDays = 0
  for (let i = volStart; i < bars.length; i += 1) {
    if (Number.isFinite(bars[i].volume) && bars[i].volume > 0) validVolDays += 1
  }
  const useVolumeUnit = validVolDays > 0 && validVolDays * 2 >= winLen
  for (let i = volStart; i < bars.length; i += 1) {
    const b = bars[i]
    const prevClose = i > 0 ? bars[i - 1].close : b.open
    const pct = b.changePct ?? (prevClose > 0 ? ((b.close - prevClose) / prevClose) * 100 : 0)
    const rawAct = useVolumeUnit ? b.volume : (b.turnover ?? 0)
    const act = Number.isFinite(rawAct) ? rawAct : 0
    if (act <= 0) continue
    if (pct > 0) {
      upSum += act
      upCnt += 1
    } else if (pct < 0) {
      dnSum += act
      dnCnt += 1
    }
  }
  const upDownVolRatio10d =
    upCnt > 0 && dnCnt > 0
      ? Math.min(9.99, (upSum / upCnt) / (dnSum / dnCnt))
      : upCnt >= 3 && dnCnt === 0
        ? 3.0
        : null

  const h60 = maxHighIn(bars, 60)
  const h120 = maxHighIn(bars, 120)
  const hAll = maxHighIn(bars, bars.length)
  const fromHigh60Pct = h60.high > 0 ? Math.min(0, ((cur - h60.high) / h60.high) * 100) : 0
  const fromHigh120Pct = h120.high > 0 ? Math.min(0, ((cur - h120.high) / h120.high) * 100) : 0
  const fromHighAllPct = hAll.high > 0 ? Math.min(0, ((cur - hAll.high) / hAll.high) * 100) : 0

  // 4 组「筹码轻·蓄势突破」硬条件逐项诊断（与策略页 S1 口径完全一致；散户项按标的行延迟合并）
  const highFloor = profitRatio >= 95 ? -15 : -12
  const passOverhead = profitRatio >= COILED_THRESHOLDS.profitMin && fromHigh120Pct >= highFloor
  const passLock =
    conc70 <= COILED_THRESHOLDS.conc70Max &&
    costDiffPct >= COILED_THRESHOLDS.costDiffMin &&
    costDiffPct <= COILED_THRESHOLDS.costDiffMax
  const volHealthy = upDownVolRatio10d == null || upDownVolRatio10d >= COILED_THRESHOLDS.volRatioMin
  const passCoiled =
    biasMa5 != null &&
    biasMa5 <= COILED_THRESHOLDS.biasMa5Max &&
    biasMa20 != null &&
    biasMa20 <= COILED_THRESHOLDS.biasMa20Max &&
    ret5 != null &&
    ret5 >= COILED_THRESHOLDS.ret5Min &&
    ret5 <= COILED_THRESHOLDS.ret5Max

  // 阶段自动分类
  let stageId: ChipStageId
  let stageLabel: string
  let stageTone: ChipStageTone
  const isOverheated =
    (biasMa5 != null && biasMa5 > COILED_THRESHOLDS.biasMa5Max) ||
    (biasMa20 != null && biasMa20 > COILED_THRESHOLDS.biasMa20Max) ||
    (ret5 != null && ret5 > COILED_THRESHOLDS.ret5Max)

  if (profitRatio >= COILED_THRESHOLDS.profitMin && isOverheated) {
    stageId = "climax-accel"
    stageLabel = "脱离蓄势 · 加速高潮"
    stageTone = "warn"
  } else if (
    profitRatio >= 95 &&
    fromHigh120Pct >= -2.5 &&
    (biasMa5 == null || biasMa5 <= COILED_THRESHOLDS.biasMa5Max) &&
    (turn5 == null || turn5 <= 8)
  ) {
    stageId = "vacuum-climb"
    stageLabel = "真空新高 · 慢牛蓄势"
    stageTone = "ok"
  } else if (
    profitRatio >= COILED_THRESHOLDS.profitMin &&
    fromHigh120Pct >= highFloor &&
    conc70 <= COILED_THRESHOLDS.conc70Max &&
    maBullShort &&
    (biasMa5 == null || biasMa5 <= COILED_THRESHOLDS.biasMa5Max)
  ) {
    stageId = "coiled-breakout"
    stageLabel = "箱体上沿 · 临界蓄势"
    stageTone = "accent"
  } else if (profitRatio < 65) {
    stageId = "overhead-pressure"
    stageLabel = "上方承压 · 消化套牢"
    stageTone = "muted"
  } else {
    stageId = "consolidation"
    stageLabel = "温和整理 · 蓄势观察"
    stageTone = "muted"
  }

  // 关键阻力 & 防守位
  const keyResist =
    profitRatio >= 98.5 && fromHighAllPct >= -1.5
      ? `近 ${bars.length} 日新高真空区`
      : h120.high > cur * 1.005
        ? `${h120.high.toFixed(2)}（半年高${h120.date ? ` ${h120.date.slice(5)}` : ""}）${
            overheadPeakPrice && Math.abs(overheadPeakPrice - h120.high) / cur > 0.02
              ? ` / 筹码压 ${overheadPeakPrice.toFixed(2)}`
              : ""
          }`
        : overheadPeakPrice
          ? `${overheadPeakPrice.toFixed(2)}（上方套牢峰）`
          : `${hAll.high.toFixed(2)}（区间高）`

  const supportParts: string[] = []
  if (ma5 != null) supportParts.push(`${ma5.toFixed(2)} (MA5)`)
  if (peakPrice > 0 && peakPrice <= cur * 1.02) {
    supportParts.push(`${peakPrice.toFixed(2)} (主峰)`)
  } else if (ma20 != null) {
    supportParts.push(`${ma20.toFixed(2)} (MA20)`)
  }
  const keySupport = supportParts.length > 0 ? supportParts.join(" / ") : `${avgCost.toFixed(2)} (均成本)`

  // 一句话客观技术诊断
  const fmtPctSign = (v: number | null) =>
    v != null ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%` : "--"
  let verdict: string
  if (stageId === "vacuum-climb") {
    verdict = `获利盘 ${profitRatio.toFixed(1)}% 且贴近近 ${bars.length} 日高点，主筹峰锁定在 ${peakPrice.toFixed(2)}（70%集中度 ${conc70.toFixed(1)}%），${
      turn5 != null ? `5日均换手 ${turn5.toFixed(1)}% 较克制、` : ""
    }MA5乖离 ${fmtPctSign(biasMa5)}，呈上方真空慢推态，防守看 MA5 与底峰承接。`
  } else if (stageId === "coiled-breakout") {
    verdict = `获利盘达 ${profitRatio.toFixed(1)}%（上方套牢仅 ${overheadTotal.toFixed(1)}%），70% 筹码紧凑锁定在 ${p15.toFixed(2)}–${p85.toFixed(2)}（集中度 ${conc70.toFixed(1)}%），距半年高 ${fromHigh120Pct.toFixed(1)}% 且乖离受控，贴合蓄势临界突破形态；观察放量突破前高与主峰 ${peakPrice.toFixed(2)} 防守。`
  } else if (stageId === "climax-accel") {
    verdict = `虽获利盘高达 ${profitRatio.toFixed(1)}%、上方套牢仅 ${overheadTotal.toFixed(1)}%，但 MA5 乖离已达 ${fmtPctSign(biasMa5)}（5日涨幅 ${fmtPctSign(ret5)}），已脱离低位蓄势进入加速兑现段，警惕前高分歧与获利回吐，宜看缩量回踩承接。`
  } else if (stageId === "overhead-pressure") {
    verdict = `当前上方套牢盘占比 ${overheadTotal.toFixed(1)}%（均成本 ${avgCost.toFixed(2)}，距半年高 ${fromHigh120Pct.toFixed(1)}%），尚处套牢筹码消化阶段，需持续放量换手将主筹峰上移或回踩夯实底部后再看突破力度。`
  } else {
    verdict = `获利盘 ${profitRatio.toFixed(1)}%、70% 筹码集中度 ${conc70.toFixed(1)}%（主筹峰 ${peakPrice.toFixed(2)}），当前位于均线与筹码整理区间；若后续缩量夯实、阳线放量并站稳多头均线，可跟踪临界突破信号。`
  }

  const stats: BaseChipStats = {
    sampleDays: bars.length,
    close: cur,
    lastDate: last.date,
    lastPct: last.changePct,
    cyqBins,
    profitRatio,
    overheadTotal,
    overheadBands: {
      near0to5: near0to5 * 100,
      mid5to15: mid5to15 * 100,
      far15Plus: far15Plus * 100,
    },
    avgCost,
    peakPrice,
    costDiffPct,
    conc70,
    conc90,
    p05,
    p15,
    p50,
    p85,
    p95,
    ma5,
    ma10,
    ma20,
    ma60,
    ma120,
    ma250,
    biasMa5,
    biasMa20,
    biasMa60,
    ret5,
    ret20,
    turn5,
    turn20,
    upDownVolRatio10d,
    high60: h60.high,
    high120: h120.high,
    highAll: hAll.high,
    fromHigh60Pct,
    fromHigh120Pct,
    fromHighAllPct,
    maBullFull,
    maBullShort,
    stageId,
    stageLabel,
    stageTone,
    keyResist,
    keySupport,
    verdict,
    highFloor,
    passOverhead,
    passLock,
    volHealthy,
    passCoiled,
  }
  if (!byBin) {
    byBin = new Map()
    baseChipStatsCache.set(bars, byBin)
  }
  byBin.set(binCount, stats)
  return stats
}

/**
 * 基于前复权日 K（最高 260 日）运行换手率衰减三角 CYQ 筹码模型与蓄势突破诊断。
 * 与桌面/Web 详情抽屉的 K 线缓存共用数据，并按 bars 引用缓存 CYQ 分布，零重复计算。
 */
export function analyzeStockChips(
  bars: KlineBar[],
  item?: StockRow | null,
  binCount = 120,
): StockChipAnalysis | null {
  if (bars.length < MIN_CYQ_BARS) return null
  const retail = item ? getRetailIndex(item) : null
  const cacheKey = `${binCount}|${retail == null ? "n" : retail.toFixed(4)}`
  let byKey = fullChipAnalysisCache.get(bars)
  if (byKey?.has(cacheKey)) return byKey.get(cacheKey) ?? null

  const base = computeBaseChipStats(bars, binCount)
  if (!base) {
    if (!byKey) {
      byKey = new Map()
      fullChipAnalysisCache.set(bars, byKey)
    }
    byKey.set(cacheKey, null)
    return null
  }

  const retailHealthy = retail == null || retail <= COILED_THRESHOLDS.retailMax
  const passTrendVol = base.maBullFull && base.volHealthy && retailHealthy
  const checks: ChipRuleCheck[] = [
    {
      id: "overhead",
      label: "上方无套牢",
      passed: base.passOverhead,
      detail: `获利盘 ${base.profitRatio.toFixed(1)}%（≥${COILED_THRESHOLDS.profitMin}%），距半年高 ${base.fromHigh120Pct.toFixed(1)}%（≥${base.highFloor}%）`,
    },
    {
      id: "lock",
      label: "单峰锁定",
      passed: base.passLock,
      detail: `70%集中度 ${base.conc70.toFixed(1)}%（≤${COILED_THRESHOLDS.conc70Max}%），成本溢价 ${base.costDiffPct >= 0 ? "+" : ""}${base.costDiffPct.toFixed(1)}%（${COILED_THRESHOLDS.costDiffMin}%~${COILED_THRESHOLDS.costDiffMax}%）`,
    },
    {
      id: "trendVol",
      label: "多头量价",
      passed: passTrendVol,
      detail: `${base.maBullFull ? "均线多头" : "均线未多头"} · 10日阳阴量比 ${base.upDownVolRatio10d != null ? `${base.upDownVolRatio10d.toFixed(2)}x` : "--"}${retail != null ? ` · 散户 ${retail.toFixed(2)}%（≤+${COILED_THRESHOLDS.retailMax}%）` : ""}`,
    },
    {
      id: "coiled",
      label: "低乖离蓄势",
      passed: base.passCoiled,
      detail: `MA5乖离 ${base.biasMa5 != null ? `${base.biasMa5 >= 0 ? "+" : ""}${base.biasMa5.toFixed(1)}%` : "--"}（≤${COILED_THRESHOLDS.biasMa5Max}%），MA20乖离 ${base.biasMa20 != null ? `${base.biasMa20 >= 0 ? "+" : ""}${base.biasMa20.toFixed(1)}%` : "--"}（≤${COILED_THRESHOLDS.biasMa20Max}%），5日涨幅 ${base.ret5 != null ? `${base.ret5 >= 0 ? "+" : ""}${base.ret5.toFixed(1)}%` : "--"}（${COILED_THRESHOLDS.ret5Min}%~${COILED_THRESHOLDS.ret5Max}%）`,
    },
  ]
  const passedChecks = checks.filter((c) => c.passed).length

  const result: StockChipAnalysis = {
    sampleDays: base.sampleDays,
    close: base.close,
    lastDate: base.lastDate,
    lastPct: base.lastPct,
    cyqBins: base.cyqBins,
    profitRatio: base.profitRatio,
    overheadTotal: base.overheadTotal,
    overheadBands: base.overheadBands,
    avgCost: base.avgCost,
    peakPrice: base.peakPrice,
    costDiffPct: base.costDiffPct,
    conc70: base.conc70,
    conc90: base.conc90,
    p05: base.p05,
    p15: base.p15,
    p50: base.p50,
    p85: base.p85,
    p95: base.p95,
    ma5: base.ma5,
    ma10: base.ma10,
    ma20: base.ma20,
    ma60: base.ma60,
    ma120: base.ma120,
    ma250: base.ma250,
    biasMa5: base.biasMa5,
    biasMa20: base.biasMa20,
    biasMa60: base.biasMa60,
    ret5: base.ret5,
    ret20: base.ret20,
    turn5: base.turn5,
    turn20: base.turn20,
    upDownVolRatio10d: base.upDownVolRatio10d,
    high60: base.high60,
    high120: base.high120,
    highAll: base.highAll,
    fromHigh60Pct: base.fromHigh60Pct,
    fromHigh120Pct: base.fromHigh120Pct,
    fromHighAllPct: base.fromHighAllPct,
    maBullFull: base.maBullFull,
    maBullShort: base.maBullShort,
    stageId: base.stageId,
    stageLabel: base.stageLabel,
    stageTone: base.stageTone,
    keyResist: base.keyResist,
    keySupport: base.keySupport,
    checks,
    passedChecks,
    verdict: base.verdict,
  }
  if (!byKey) {
    byKey = new Map()
    fullChipAnalysisCache.set(bars, byKey)
  }
  byKey.set(cacheKey, result)
  return result
}
