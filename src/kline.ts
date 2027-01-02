import { getStockKline } from "./api"
import { createAsyncTtlCache } from "./asyncCache"
import { normalizeStockCode } from "./stock"
import type { KlineBar, StockKlineView } from "./types"

const CACHE_TTL_MS = 10 * 60 * 1000

const klineCache = createAsyncTtlCache<StockKlineView>(
  normalizeStockCode,
  "暂不支持该股票代码",
  (code) => getStockKline(code, 260),
  CACHE_TTL_MS,
)

export function loadStockKline(code: string): Promise<StockKlineView> {
  return klineCache.load(code)
}

export function peekStockKline(code: string): StockKlineView | undefined {
  return klineCache.peek(code)
}

export function clearStockKline(code?: string): void {
  klineCache.clear(code)
}

export function computeMovingAverage(bars: KlineBar[], period: number): Array<number | null> {
  if (period <= 0 || bars.length === 0) return []
  const out: Array<number | null> = new Array(bars.length).fill(null)
  let sum = 0
  let invalidCount = 0
  for (let i = 0; i < bars.length; i += 1) {
    const val = bars[i].close
    if (Number.isFinite(val)) sum += val
    else invalidCount += 1
    if (i >= period) {
      const prev = bars[i - period].close
      if (Number.isFinite(prev)) sum -= prev
      else invalidCount -= 1
    }
    if (i >= period - 1 && invalidCount === 0) {
      out[i] = sum / period
    }
  }
  return out
}

export type CandleGeom = {
  index: number
  x: number
  width: number
  wickTop: number
  wickBottom: number
  bodyTop: number
  bodyHeight: number
  closeY: number
  volTop: number
  volHeight: number
  up: boolean
  ma5: number | null
  ma10: number | null
  ma20: number | null
  bar: KlineBar
}

export type KlineRefLine = {
  label: string
  price: number
  y: number
  tone: "cost" | "target" | "stop"
}

export type KlineChartGeometry = {
  width: number
  height: number
  padX: number
  plotLeft: number
  plotRight: number
  cyqLeft: number
  cyqWidth: number
  priceTop: number
  priceBottom: number
  volTop: number
  volBottom: number
  minPrice: number
  maxPrice: number
  paddedMin: number
  paddedMax: number
  candles: CandleGeom[]
  ma5Path: string
  ma10Path: string
  ma20Path: string
  refLines: KlineRefLine[]
  useTurnoverForSub: boolean
}

export function buildKlineGeometry(
  allBars: KlineBar[],
  width = 360,
  height = 176,
  refs: Array<{ label: string; price: number | null | undefined; tone: "cost" | "target" | "stop" }> = [],
  visibleSpan?: number,
  rightReservePx = 0,
): KlineChartGeometry | null {
  if (!allBars.length) return null
  const padX = 8
  const cyqGap = rightReservePx > 0 ? 8 : 0
  const cyqWidth = Math.max(0, Math.min(Math.round(width * 0.32), rightReservePx))
  const plotLeft = padX
  const plotW = Math.max(40, width - padX * 2 - cyqWidth - cyqGap)
  const plotRight = plotLeft + plotW
  const cyqLeft = cyqWidth > 0 ? plotRight + cyqGap : plotRight
  const priceTop = 12
  const priceBottom = Math.round(height * 0.68)
  const volTop = priceBottom + 10
  const volBottom = height - 6
  const priceH = Math.max(20, priceBottom - priceTop)
  const volH = Math.max(12, volBottom - volTop)

  // 先在完整序列上计算 MA5/MA10/MA20，再截取可视周期，确保 20 日视图中 MA10/MA20 完整连续显示。
  const ma5All = computeMovingAverage(allBars, 5)
  const ma10All = computeMovingAverage(allBars, 10)
  const ma20All = computeMovingAverage(allBars, 20)
  const start =
    visibleSpan != null && visibleSpan > 0 && allBars.length > visibleSpan
      ? allBars.length - visibleSpan
      : 0
  const bars = start > 0 ? allBars.slice(start) : allBars
  const ma5 = start > 0 ? ma5All.slice(start) : ma5All
  const ma10 = start > 0 ? ma10All.slice(start) : ma10All
  const ma20 = start > 0 ? ma20All.slice(start) : ma20All

  let minPrice = Infinity
  let maxPrice = -Infinity
  let hasVolume = false
  let maxSub = 0

  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i]
    if (b.low < minPrice) minPrice = b.low
    if (b.high > maxPrice) maxPrice = b.high
    if (b.volume > 0) hasVolume = true
    for (const m of [ma5[i], ma10[i], ma20[i]]) {
      if (m != null) {
        if (m < minPrice) minPrice = m
        if (m > maxPrice) maxPrice = m
      }
    }
  }

  const useTurnoverForSub = !hasVolume
  for (let i = 0; i < bars.length; i += 1) {
    const v = useTurnoverForSub ? (bars[i].turnover ?? 0) : bars[i].volume
    if (v > maxSub) maxSub = v
  }

  if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) return null
  const span = Math.max(maxPrice - minPrice, maxPrice * 0.02, 0.01)
  const paddedMin = minPrice - span * 0.06
  const paddedMax = maxPrice + span * 0.06
  const priceRange = paddedMax - paddedMin

  const yOf = (price: number) => priceTop + ((paddedMax - price) / priceRange) * priceH
  const step = plotW / bars.length
  const candleWidth = Math.max(0.65, Math.min(9, step * 0.72))

  const candles: CandleGeom[] = []
  const ma5Pts: string[] = []
  const ma10Pts: string[] = []
  const ma20Pts: string[] = []

  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i]
    const cx = padX + step * i + step * 0.5
    const up = b.close >= b.open
    const yOpen = yOf(b.open)
    const yClose = yOf(b.close)
    const yHigh = yOf(b.high)
    const yLow = yOf(b.low)
    const bodyTop = Math.min(yOpen, yClose)
    const bodyHeight = Math.max(1.2, Math.abs(yClose - yOpen))

    const subVal = useTurnoverForSub ? (b.turnover ?? 0) : b.volume
    const h = maxSub > 0 && subVal > 0 ? Math.max(1.5, (subVal / maxSub) * volH) : 1
    candles.push({
      index: i,
      x: cx,
      width: candleWidth,
      wickTop: yHigh,
      wickBottom: yLow,
      bodyTop,
      bodyHeight,
      closeY: yClose,
      volTop: volBottom - h,
      volHeight: h,
      up,
      ma5: ma5[i],
      ma10: ma10[i],
      ma20: ma20[i],
      bar: b,
    })

    if (ma5[i] != null) ma5Pts.push(`${cx.toFixed(1)},${yOf(ma5[i]!).toFixed(1)}`)
    if (ma10[i] != null) ma10Pts.push(`${cx.toFixed(1)},${yOf(ma10[i]!).toFixed(1)}`)
    if (ma20[i] != null) ma20Pts.push(`${cx.toFixed(1)},${yOf(ma20[i]!).toFixed(1)}`)
  }

  // 仅绘制落在可视价格区间附近的自选参考线，避免极端目标价把 K 线压缩成直线
  const refLines: KlineRefLine[] = []
  for (const r of refs) {
    if (r.price == null || !Number.isFinite(r.price) || r.price <= 0) continue
    if (r.price >= paddedMin && r.price <= paddedMax) {
      refLines.push({
        label: r.label,
        price: r.price,
        y: yOf(r.price),
        tone: r.tone,
      })
    }
  }

  return {
    width,
    height,
    padX,
    plotLeft,
    plotRight,
    cyqLeft,
    cyqWidth,
    priceTop,
    priceBottom,
    volTop,
    volBottom,
    minPrice,
    maxPrice,
    paddedMin,
    paddedMax,
    candles,
    ma5Path: ma5Pts.join(" "),
    ma10Path: ma10Pts.join(" "),
    ma20Path: ma20Pts.join(" "),
    refLines,
    useTurnoverForSub,
  }
}
